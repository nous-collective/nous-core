/**
 * NOUS Protocol — Deployment Script
 *
 * Deploy order matters:
 *   1. EfficiencyOracle  (no deps)
 *   2. NSTToken          (needs protocolFund address)
 *   3. Staking           (needs token + oracle + fund addresses)
 *   4. Wire up roles
 */

const hre = require("hardhat");

async function main() {
  const [deployer] = await hre.ethers.getSigners();
  console.log("Deploying with:", deployer.address);

  // Read fund addresses from env; fall back to deployer on local network for testing
  const isLocal = hre.network.name === "localhost" || hre.network.name === "hardhat";
  const protocolFund   = process.env.PROTOCOL_FUND_ADDRESS   || deployer.address;
  const efficiencyFund = process.env.EFFICIENCY_FUND_ADDRESS || deployer.address;
  const auditFund      = process.env.AUDIT_FUND_ADDRESS      || deployer.address;

  if (!isLocal && protocolFund === deployer.address) {
    throw new Error("Set PROTOCOL_FUND_ADDRESS, EFFICIENCY_FUND_ADDRESS, AUDIT_FUND_ADDRESS in .env before deploying to a real network.");
  }

  // ── 1. EfficiencyOracle ────────────────────────────────────────────────────
  const Oracle = await hre.ethers.getContractFactory("EfficiencyOracle");
  const oracle = await Oracle.deploy(deployer.address);
  await oracle.waitForDeployment();
  console.log("EfficiencyOracle:", await oracle.getAddress());

  // ── 2. NSTToken ────────────────────────────────────────────────────────────
  const Token = await hre.ethers.getContractFactory("NSTToken");
  const token = await Token.deploy(deployer.address, protocolFund);
  await token.waitForDeployment();
  console.log("NSTToken:        ", await token.getAddress());

  // ── 3. Staking ─────────────────────────────────────────────────────────────
  const Staking = await hre.ethers.getContractFactory("Staking");
  const staking = await Staking.deploy(
    deployer.address,
    await token.getAddress(),
    await oracle.getAddress(),
    efficiencyFund,
    auditFund,
  );
  await staking.waitForDeployment();
  console.log("Staking:         ", await staking.getAddress());

  // ── 4. Wire roles ──────────────────────────────────────────────────────────
  const MINTER_ROLE   = hre.ethers.keccak256(hre.ethers.toUtf8Bytes("MINTER_ROLE"));
  const TRANSFER_ROLE = hre.ethers.keccak256(hre.ethers.toUtf8Bytes("TRANSFER_ROLE"));
  const ORACLE_ROLE   = hre.ethers.keccak256(hre.ethers.toUtf8Bytes("ORACLE_ROLE"));

  await (await token.grantRole(MINTER_ROLE,   await staking.getAddress())).wait();
  await (await token.grantRole(TRANSFER_ROLE, await staking.getAddress())).wait();
  console.log("Staking granted MINTER_ROLE + TRANSFER_ROLE on NSTToken");

  // Oracle role stays with deployer (will be transferred to off-chain oracle service)
  await (await oracle.grantRole(ORACLE_ROLE, deployer.address)).wait();
  console.log("Deployer granted ORACLE_ROLE on EfficiencyOracle (transfer to oracle service before mainnet)");

  // ── 5. Persist addresses ───────────────────────────────────────────────────
  const fs = require("fs");
  const addresses = {
    network:          hre.network.name,
    deployedAt:       new Date().toISOString(),
    EfficiencyOracle: await oracle.getAddress(),
    NSTToken:         await token.getAddress(),
    Staking:          await staking.getAddress(),
    protocolFund,
    efficiencyFund,
    auditFund,
  };
  fs.writeFileSync(
    `deployments-${hre.network.name}.json`,
    JSON.stringify(addresses, null, 2),
  );
  console.log(`\nAddresses saved to deployments-${hre.network.name}.json`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
