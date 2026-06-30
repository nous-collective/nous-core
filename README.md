# NOUS Protocol

> *Autonomous Intelligence Ecosystem — Intelligence Producers over Compute Providers*

---

## Vision

NOUS is a decentralized protocol that coordinates intelligence production. It distinguishes between two roles:

- **Intelligence Producer** — designs tasks, evaluates quality, curates data, writes algorithms
- **Compute Provider** — contributes hardware, runs training jobs, proves completion

NST (NOUS Service Token) is issued only as evidence of verified work. It is not a financial instrument, not tradable on open markets, and confers no claim to profits.

---

## Constitution (8 Articles)

### Article 1 — Token Is Not a Security
NST cannot be listed on any exchange, cannot be transferred peer-to-peer, and cannot be purchased with fiat or crypto. It is minted exclusively against verified work units. No secondary market. No price discovery mechanism.

### Article 2 — Work Primacy
All rewards are proportional to verified output, not stake size or seniority. The Efficiency Coefficient (1.00x–2.00x) is the sole amplifier.

### Article 3 — Ethical Filter Is Non-Negotiable
Every code contribution passes through the Ethics Bot before any on-chain action. Submissions that fail are rejected automatically; repeated failures trigger stake slash.

### Article 4 — Proof of Training Is Mandatory
Compute Providers must submit a Loss-Hash Chain proving each training step is causally linked to the previous one. Submitting a pre-trained model as original work is cryptographically impossible.

### Article 5 — Slash Serves the System
Slashed collateral is split:
- 50% → Efficiency Fund (top-10 performers of the epoch)
- 50% → Audit Fund (multi-sig, covers infra and security audits)

### Article 6 — Protocol Sustainability Fee
2% of every mint is reserved for protocol operations (infra, audits, Ethics Bot database updates). This rate is fixed in contract; changing it requires on-chain governance with 67% quorum. **Note: final rate and legal framing must be reviewed by counsel before mainnet.**

### Article 7 — Governance Is On-Chain
No founder can unilaterally change reward rates, ethical filters, or slash parameters after genesis. Changes require proposal + quorum vote recorded on-chain.

### Article 8 — No Profit Promise
No participant, document, or communication may promise token appreciation, ROI, or financial return. Violation results in immediate removal from the organization.

---

## Repository Structure

```
nous-protocol/
├── contracts/
│   ├── NSTToken.sol          # Non-transferable token
│   ├── Staking.sol           # Collateral + reward distribution
│   └── EfficiencyOracle.sol  # Coefficient storage (off-chain computation)
├── bot/
│   └── ethics_bot.py         # Ollama-backed ethical + backdoor analysis
├── proof/
│   ├── trainer.py            # Loss-hash chain generator (Compute Provider side)
│   └── verifier.py           # Hash chain verifier (Protocol side)
└── README.md
```

---

## Participation Rules

1. Fork → Branch → PR; no direct push to `main`.
2. All PRs trigger the Ethics Bot automatically via GitHub Actions.
3. Compute Providers must register on-chain before submitting Proof-of-Training.
4. Intelligence Producers must stake minimum collateral before task creation.
5. Disputes go to on-chain arbitration; off-chain mediation is not binding.
