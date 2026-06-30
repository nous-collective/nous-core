// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "./NSTToken.sol";
import "./EfficiencyOracle.sol";

/**
 * Staking — Compute Provider collateral and reward distribution.
 *
 * Flow:
 *   1. Provider stakes ETH collateral for a task.
 *   2. Off-chain verifier (VERIFIER_ROLE) submits Proof-of-Training result.
 *   3. On success: collateral returned + NST minted weighted by Efficiency Coefficient.
 *   4. On timeout or failure: collateral slashed (50% Efficiency Fund, 50% Audit Fund).
 */
contract Staking is AccessControl, ReentrancyGuard {
    bytes32 public constant VERIFIER_ROLE = keccak256("VERIFIER_ROLE");

    NSTToken         public immutable token;
    EfficiencyOracle public immutable oracle;

    address public efficiencyFund;
    address public auditFund;

    uint256 public constant BASE_REWARD     = 100e18;  // base NST per task
    uint256 public constant MIN_STAKE       = 0.1 ether;
    uint256 public constant TASK_TIMEOUT    = 7 days;

    struct Task {
        address provider;
        uint256 stake;
        uint256 deadline;
        bool    settled;
    }

    mapping(bytes32 => Task) public tasks;

    event TaskRegistered(bytes32 indexed taskId, address indexed provider, uint256 stake);
    event TaskCompleted(bytes32 indexed taskId, uint256 reward, uint256 coefficient);
    event TaskSlashed(bytes32 indexed taskId, uint256 toEfficiency, uint256 toAudit);

    constructor(
        address admin,
        address _token,
        address _oracle,
        address _efficiencyFund,
        address _auditFund
    ) {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        token          = NSTToken(_token);
        oracle         = EfficiencyOracle(_oracle);
        efficiencyFund = _efficiencyFund;
        auditFund      = _auditFund;
    }

    function registerTask(bytes32 taskId) external payable nonReentrant {
        require(msg.value >= MIN_STAKE,           "Staking: insufficient stake");
        require(tasks[taskId].provider == address(0), "Staking: task exists");

        tasks[taskId] = Task({
            provider: msg.sender,
            stake:    msg.value,
            deadline: block.timestamp + TASK_TIMEOUT,
            settled:  false
        });

        emit TaskRegistered(taskId, msg.sender, msg.value);
    }

    /**
     * Called by off-chain verifier after Proof-of-Training passes ethics + hash-chain checks.
     */
    function completeTask(bytes32 taskId) external onlyRole(VERIFIER_ROLE) nonReentrant {
        Task storage t = tasks[taskId];
        require(!t.settled,                     "Staking: already settled");
        require(block.timestamp <= t.deadline,  "Staking: task timed out");

        t.settled = true;

        // Return collateral
        (bool ok, ) = t.provider.call{value: t.stake}("");
        require(ok, "Staking: ETH return failed");

        // Mint NST weighted by Efficiency Coefficient (10000 bps = 1.00x)
        uint256 coeff  = oracle.getCoefficient(t.provider);
        uint256 reward = (BASE_REWARD * coeff) / 10_000;
        token.mint(t.provider, reward);

        emit TaskCompleted(taskId, reward, coeff);
    }

    /**
     * Anyone can trigger slash after deadline passes without verification.
     */
    function slashTask(bytes32 taskId) external nonReentrant {
        Task storage t = tasks[taskId];
        require(!t.settled,                    "Staking: already settled");
        require(block.timestamp > t.deadline,  "Staking: not yet expired");

        t.settled = true;
        uint256 half = t.stake / 2;

        (bool ok1, ) = efficiencyFund.call{value: half}("");
        (bool ok2, ) = auditFund.call{value: t.stake - half}("");
        require(ok1 && ok2, "Staking: slash transfer failed");

        emit TaskSlashed(taskId, half, t.stake - half);
    }
}
