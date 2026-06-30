// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * NOUS Service Token (NST)
 *
 * Non-transferable. Minted only against verified work units.
 * Free-market transfer is intentionally disabled to avoid Howey Test exposure.
 * Only whitelisted protocol contracts may move tokens between accounts.
 */
contract NSTToken is AccessControl, ReentrancyGuard {
    bytes32 public constant MINTER_ROLE   = keccak256("MINTER_ROLE");
    bytes32 public constant TRANSFER_ROLE = keccak256("TRANSFER_ROLE"); // only protocol contracts

    string  public constant name     = "NOUS Service Token";
    string  public constant symbol   = "NST";
    uint8   public constant decimals = 18;

    // Protocol sustainability fee rate (basis points, 200 = 2%)
    uint256 public constant PROTOCOL_FEE_BPS = 200;
    address public protocolFund; // multi-sig

    uint256 private _totalSupply;
    mapping(address => uint256) private _balances;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Mint(address indexed to, uint256 amount, uint256 fee);

    constructor(address admin, address _protocolFund) {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        protocolFund = _protocolFund;
    }

    function totalSupply() external view returns (uint256) { return _totalSupply; }
    function balanceOf(address account) external view returns (uint256) { return _balances[account]; }

    /**
     * Mint verified work reward. 2% goes to protocol fund automatically.
     * Called only by Staking contract (MINTER_ROLE).
     */
    function mint(address to, uint256 amount) external onlyRole(MINTER_ROLE) nonReentrant {
        require(to != address(0), "NST: mint to zero");
        uint256 fee = (amount * PROTOCOL_FEE_BPS) / 10_000;
        uint256 net = amount - fee;

        _balances[to]           += net;
        _balances[protocolFund] += fee;
        _totalSupply            += amount;

        emit Mint(to, net, fee);
        emit Transfer(address(0), to, net);
        emit Transfer(address(0), protocolFund, fee);
    }

    /**
     * Controlled transfer — only whitelisted protocol contracts (TRANSFER_ROLE).
     * Users cannot call this directly.
     */
    function controlledTransfer(address from, address to, uint256 amount)
        external onlyRole(TRANSFER_ROLE) nonReentrant
    {
        require(_balances[from] >= amount, "NST: insufficient balance");
        _balances[from] -= amount;
        _balances[to]   += amount;
        emit Transfer(from, to, amount);
    }

    // Standard ERC-20 transfer functions deliberately revert.
    function transfer(address, uint256) external pure returns (bool) {
        revert("NST: non-transferable");
    }
    function transferFrom(address, address, uint256) external pure returns (bool) {
        revert("NST: non-transferable");
    }
    function approve(address, uint256) external pure returns (bool) {
        revert("NST: non-transferable");
    }
}
