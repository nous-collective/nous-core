const { expect }       = require("chai");
const { ethers }       = require("hardhat");
const { parseEther }   = ethers;

describe("NOUS Protocol", function () {
  let deployer, provider, oracle_signer, verifier;
  let token, oracle, staking;
  const TASK_ID = ethers.keccak256(ethers.toUtf8Bytes("task-001"));

  beforeEach(async () => {
    [deployer, provider, oracle_signer, verifier] = await ethers.getSigners();

    const Oracle  = await ethers.getContractFactory("EfficiencyOracle");
    oracle = await Oracle.deploy(deployer.address);

    const Token = await ethers.getContractFactory("NSTToken");
    token = await Token.deploy(deployer.address, deployer.address); // deployer as protocolFund

    const Staking = await ethers.getContractFactory("Staking");
    staking = await Staking.deploy(
      deployer.address,
      await token.getAddress(),
      await oracle.getAddress(),
      deployer.address, // efficiencyFund
      deployer.address, // auditFund
    );

    const MINTER_ROLE   = ethers.keccak256(ethers.toUtf8Bytes("MINTER_ROLE"));
    const TRANSFER_ROLE = ethers.keccak256(ethers.toUtf8Bytes("TRANSFER_ROLE"));
    const VERIFIER_ROLE = ethers.keccak256(ethers.toUtf8Bytes("VERIFIER_ROLE"));

    await token.grantRole(MINTER_ROLE,   await staking.getAddress());
    await token.grantRole(TRANSFER_ROLE, await staking.getAddress());
    await staking.grantRole(VERIFIER_ROLE, verifier.address);
  });

  // ── NSTToken ──────────────────────────────────────────────────────────────

  describe("NSTToken", () => {
    it("reverts on direct transfer", async () => {
      await expect(
        token.connect(deployer).transfer(provider.address, 1)
      ).to.be.revertedWith("NST: non-transferable");
    });

    it("mints with 2% protocol fee", async () => {
      const MINTER_ROLE = ethers.keccak256(ethers.toUtf8Bytes("MINTER_ROLE"));
      await token.grantRole(MINTER_ROLE, deployer.address);

      const amount = parseEther("1000");
      await token.mint(provider.address, amount);

      expect(await token.balanceOf(provider.address)).to.equal(parseEther("980"));
      expect(await token.balanceOf(deployer.address)).to.equal(parseEther("20"));
    });
  });

  // ── EfficiencyOracle ──────────────────────────────────────────────────────

  describe("EfficiencyOracle", () => {
    it("returns default coefficient 10000 for unknown provider", async () => {
      expect(await oracle.getCoefficient(provider.address)).to.equal(10_000);
    });

    it("rejects out-of-range coefficient", async () => {
      const ORACLE_ROLE = ethers.keccak256(ethers.toUtf8Bytes("ORACLE_ROLE"));
      await oracle.grantRole(ORACLE_ROLE, deployer.address);
      await expect(
        oracle.setCoefficient(provider.address, 25_000)
      ).to.be.revertedWith("Oracle: coefficient out of range");
    });
  });

  // ── Staking ───────────────────────────────────────────────────────────────

  describe("Staking — happy path", () => {
    it("registers task, verifies, returns stake + mints NST", async () => {
      const stake = parseEther("0.1");
      await staking.connect(provider).registerTask(TASK_ID, { value: stake });

      const balanceBefore = await ethers.provider.getBalance(provider.address);
      await staking.connect(verifier).completeTask(TASK_ID);
      const balanceAfter = await ethers.provider.getBalance(provider.address);

      // Stake returned (minus gas; just check it increased)
      expect(balanceAfter).to.be.gt(balanceBefore);

      // NST minted: BASE_REWARD * 10000/10000 * 0.98 (after fee) = 98 NST
      const nst = await token.balanceOf(provider.address);
      expect(nst).to.equal(parseEther("98")); // 100 * 1.00x - 2% fee
    });
  });

  describe("Staking — slash path", () => {
    it("slashes collateral after deadline", async () => {
      const stake = parseEther("0.1");
      await staking.connect(provider).registerTask(TASK_ID, { value: stake });

      // Fast-forward past 7-day deadline
      await ethers.provider.send("evm_increaseTime", [7 * 24 * 3600 + 1]);
      await ethers.provider.send("evm_mine", []);

      const fundBefore = await ethers.provider.getBalance(deployer.address);
      await staking.connect(deployer).slashTask(TASK_ID);
      const fundAfter = await ethers.provider.getBalance(deployer.address);

      // Fund received slash (deployer is both efficiency + audit fund in test)
      expect(fundAfter).to.be.gt(fundBefore);
    });
  });
});
