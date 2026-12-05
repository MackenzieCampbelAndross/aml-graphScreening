# AML & Fraud Graph Screening Engine

Deterministic, client-side rule evaluator and graph analysis workstation for Anti-Money Laundering (AML) and fraud typology detection.

## Features

- **Deterministic Rule & Graph Engine (`src/engine/amlEngine.ts`)**:
  - **Structuring / Smurfing**: Sliding-window detection of just-below-CTR-threshold splits (outbound structuring and coordinated inbound smurfing).
  - **Velocity Spikes**: Rolling-window transaction frequency and volume burst detection.
  - **Circular Money-Flow Cycles**: Canonicalized DFS cycle detection across directed account graphs with bottleneck flow & symmetry scoring.
  - **Fan-Out / Fan-In Mule Hubs**: Degree and pass-through retention ratio analysis for collector, distributor, and bidirectional layering hubs.
- **Interactive `<canvas>` Transaction Graph**:
  - Force-directed and radial hub layouts, zoom/pan, node dragging, hover tooltips, animated cycle paths, mule hub halos, and alert subgraph isolation.
- **Configurable Thresholds & Triage Queue**:
  - Live rule threshold tuning, deterministic 0–100 risk score breakdowns, SAR escalation/dismissal workflow, CSV transaction upload, and CSV/JSON report export.

## Development & Build

```bash
npm install
npm run dev
npm run build
```
