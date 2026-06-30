// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/access/AccessControl.sol";

/**
 * EfficiencyOracle — stores provider Efficiency Coefficients.
 *
 * Coefficient is computed off-chain (CI pipeline + Ethics Bot reports) and
 * written here by an authorized oracle. Range: 5000–20000 bps (0.50x–2.00x).
 * Default for unknown providers: 10000 (1.00x).
 *
 * Keeping computation off-chain:
 *   - Algorithm stays auditable in a separate repo.
 *   - Gas cost stays predictable.
 *   - Ethics Bot report integration is flexible.
 */
contract EfficiencyOracle is AccessControl {
    bytes32 public constant ORACLE_ROLE = keccak256("ORACLE_ROLE");

    uint256 public constant MIN_COEFF     = 5_000;   // 0.50x
    uint256 public constant MAX_COEFF     = 20_000;  // 2.00x
    uint256 public constant DEFAULT_COEFF = 10_000;  // 1.00x

    mapping(address => uint256) private _coefficients;

    event CoefficientUpdated(address indexed provider, uint256 coefficient);

    constructor(address admin) {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    function setCoefficient(address provider, uint256 coeff) external onlyRole(ORACLE_ROLE) {
        require(coeff >= MIN_COEFF && coeff <= MAX_COEFF, "Oracle: coefficient out of range");
        _coefficients[provider] = coeff;
        emit CoefficientUpdated(provider, coeff);
    }

    function getCoefficient(address provider) external view returns (uint256) {
        uint256 c = _coefficients[provider];
        return c == 0 ? DEFAULT_COEFF : c;
    }
}
