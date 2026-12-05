export type AlertTypology = 'STRUCTURING' | 'VELOCITY' | 'CYCLE' | 'MULE_HUB';
export type AlertSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
export type AlertStatus = 'OPEN' | 'ESCALATED' | 'DISMISSED';

export interface Transaction {
  id: string;
  timestamp: string;
  tsMs: number;
  sender: string;
  receiver: string;
  amount: number;
  currency: string;
  channel: string;
}

export interface RuleThresholds {
  reportingThreshold: number;
  structuringFloorPct: number;
  structuringMinCount: number;
  structuringWindowHours: number;
  velocityWindowHours: number;
  velocityMaxTxns: number;
  velocityMaxVolume: number;
  cycleMinLength: number;
  cycleMaxLength: number;
  cycleMinVolume: number;
  muleFanInThreshold: number;
  muleFanOutThreshold: number;
  mulePassThroughMinRatio: number;
}

export const DEFAULT_THRESHOLDS: RuleThresholds = {
  reportingThreshold: 10000,
  structuringFloorPct: 0.75,
  structuringMinCount: 3,
  structuringWindowHours: 48,
  velocityWindowHours: 6,
  velocityMaxTxns: 6,
  velocityMaxVolume: 45000,
  cycleMinLength: 2,
  cycleMaxLength: 6,
  cycleMinVolume: 5000,
  muleFanInThreshold: 4,
  muleFanOutThreshold: 4,
  mulePassThroughMinRatio: 0.65,
};

export interface RuleContribution {
  rule: string;
  points: number;
  detail: string;
}

export interface AmlAlert {
  id: string;
  typology: AlertTypology;
  title: string;
  summary: string;
  severity: AlertSeverity;
  riskScore: number;
  breakdown: RuleContribution[];
  accounts: string[];
  transactionIds: string[];
  edgeKeys: string[];
  totalVolume: number;
  detectedAt: string;
}

export interface GraphNode {
  id: string;
  inDegree: number;
  outDegree: number;
  totalIn: number;
  totalOut: number;
  txCount: number;
  riskScore: number;
  typologies: AlertTypology[];
  isCycleMember: boolean;
  isMuleHub: boolean;
  breakdown: RuleContribution[];
}

export interface GraphEdge {
  key: string;
  source: string;
  target: string;
  totalAmount: number;
  txCount: number;
  txIds: string[];
  flaggedTypologies: AlertTypology[];
  isCycleEdge: boolean;
}

export interface ScreeningStats {
  totalTxns: number;
  totalVolume: number;
  uniqueAccounts: number;
  flaggedAccounts: number;
  criticalAlerts: number;
  cyclesDetected: number;
  muleHubsDetected: number;
  structuringRings: number;
  velocitySpikes: number;
}

export interface ScreeningResult {
  transactions: Transaction[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  alerts: AmlAlert[];
  stats: ScreeningStats;
}

export function scoreToSeverity(score: number): AlertSeverity {
  if (score >= 80) return 'CRITICAL';
  if (score >= 60) return 'HIGH';
  if (score >= 35) return 'MEDIUM';
  return 'LOW';
}

function clampScore(score: number): number {
  return Math.max(0, Math.min(100, Math.round(score)));
}

/**
 * Deterministic AML & Fraud Graph Screening Engine.
 * Evaluates Structuring/Smurfing, Velocity Spikes, Circular Cycles (DFS), and Mule Hubs.
 */
export function runAmlScreening(
  rawTransactions: Transaction[],
  thresholds: RuleThresholds
): ScreeningResult {
  const transactions = [...rawTransactions].sort((a, b) => a.tsMs - b.tsMs);

  // Build graph structures
  const nodeMap = new Map<
    string,
    {
      id: string;
      inSet: Set<string>;
      outSet: Set<string>;
      totalIn: number;
      totalOut: number;
      txCount: number;
      inTxns: Transaction[];
      outTxns: Transaction[];
      allTxns: Transaction[];
      breakdown: RuleContribution[];
      typologies: Set<AlertTypology>;
      isCycleMember: boolean;
      isMuleHub: boolean;
    }
  >();

  const ensureNode = (id: string) => {
    let n = nodeMap.get(id);
    if (!n) {
      n = {
        id,
        inSet: new Set<string>(),
        outSet: new Set<string>(),
        totalIn: 0,
        totalOut: 0,
        txCount: 0,
        inTxns: [],
        outTxns: [],
        allTxns: [],
        breakdown: [],
        typologies: new Set<AlertTypology>(),
        isCycleMember: false,
        isMuleHub: false,
      };
      nodeMap.set(id, n);
    }
    return n;
  };

  const edgeMap = new Map<string, GraphEdge>();

  for (const tx of transactions) {
    const s = ensureNode(tx.sender);
    const r = ensureNode(tx.receiver);

    s.outSet.add(tx.receiver);
    s.totalOut += tx.amount;
    s.txCount += 1;
    s.outTxns.push(tx);
    s.allTxns.push(tx);

    r.inSet.add(tx.sender);
    r.totalIn += tx.amount;
    r.txCount += 1;
    r.inTxns.push(tx);
    r.allTxns.push(tx);

    const edgeKey = `${tx.sender}->${tx.receiver}`;
    let edge = edgeMap.get(edgeKey);
    if (!edge) {
      edge = {
        key: edgeKey,
        source: tx.sender,
        target: tx.receiver,
        totalAmount: 0,
        txCount: 0,
        txIds: [],
        flaggedTypologies: [],
        isCycleEdge: false,
      };
      edgeMap.set(edgeKey, edge);
    }
    edge.totalAmount += tx.amount;
    edge.txCount += 1;
    edge.txIds.push(tx.id);
  }

  const alerts: AmlAlert[] = [];
  let alertSeq = 1;
  const nextAlertId = (prefix: string) => `${prefix}-${String(alertSeq++).padStart(3, '0')}`;

  const markEdgeTypology = (edgeKey: string, typology: AlertTypology) => {
    const e = edgeMap.get(edgeKey);
    if (e && !e.flaggedTypologies.includes(typology)) {
      e.flaggedTypologies.push(typology);
    }
    if (e && typology === 'CYCLE') {
      e.isCycleEdge = true;
    }
  };

  const addNodeContribution = (
    nodeId: string,
    typology: AlertTypology,
    rule: string,
    points: number,
    detail: string
  ) => {
    const n = nodeMap.get(nodeId);
    if (!n) return;
    n.typologies.add(typology);
    n.breakdown.push({ rule, points, detail });
    if (typology === 'CYCLE') n.isCycleMember = true;
    if (typology === 'MULE_HUB') n.isMuleHub = true;
  };

  // =========================================================================
  // 1. STRUCTURING / SMURFING (Just-below-threshold splits)
  // =========================================================================
  const floorAmt = thresholds.reportingThreshold * thresholds.structuringFloorPct;
  const structWindowMs = thresholds.structuringWindowHours * 3600 * 1000;

  // Check outbound structuring per sender AND inbound smurfing per receiver
  for (const node of nodeMap.values()) {
    const nearThresholdOut = node.outTxns.filter(
      (tx) => tx.amount >= floorAmt && tx.amount < thresholds.reportingThreshold
    );

    if (nearThresholdOut.length >= thresholds.structuringMinCount) {
      // Sliding window check
      let bestWindow: Transaction[] = [];
      for (let i = 0; i < nearThresholdOut.length; i++) {
        const winStart = nearThresholdOut[i].tsMs;
        const win = nearThresholdOut.filter(
          (tx) => tx.tsMs >= winStart && tx.tsMs <= winStart + structWindowMs
        );
        if (win.length > bestWindow.length) {
          bestWindow = win;
        }
      }

      if (bestWindow.length >= thresholds.structuringMinCount) {
        const totalVol = bestWindow.reduce((sum, t) => sum + t.amount, 0);
        if (totalVol > thresholds.reportingThreshold) {
          const avgRatio =
            totalVol / bestWindow.length / thresholds.reportingThreshold;
          const basePts = 42;
          const countBonus = Math.min(25, (bestWindow.length - thresholds.structuringMinCount + 1) * 7);
          const proximityBonus = avgRatio >= 0.9 ? 18 : 10;
          const riskScore = clampScore(basePts + countBonus + proximityBonus);

          const involvedAccounts = Array.from(
            new Set([node.id, ...bestWindow.map((t) => t.receiver)])
          );
          const edgeKeys = Array.from(
            new Set(bestWindow.map((t) => `${t.sender}->${t.receiver}`))
          );
          edgeKeys.forEach((k) => markEdgeTypology(k, 'STRUCTURING'));

          const breakdown: RuleContribution[] = [
            {
              rule: 'Below-Threshold Split Pattern',
              points: basePts,
              detail: `${bestWindow.length} txns between $${Math.round(floorAmt).toLocaleString()} and $${thresholds.reportingThreshold.toLocaleString()} within ${thresholds.structuringWindowHours}h`,
            },
            {
              rule: 'Split Frequency Multiplier',
              points: countBonus,
              detail: `${bestWindow.length} split legs totaling $${Math.round(totalVol).toLocaleString()}`,
            },
            {
              rule: 'CTR Proximity Margin',
              points: proximityBonus,
              detail: `Average leg is ${(avgRatio * 100).toFixed(1)}% of $${thresholds.reportingThreshold.toLocaleString()} CTR limit`,
            },
          ];

          addNodeContribution(
            node.id,
            'STRUCTURING',
            'Outbound Structuring',
            riskScore,
            `${bestWindow.length} near-threshold splits ($${Math.round(totalVol).toLocaleString()})`
          );

          alerts.push({
            id: nextAlertId('STR'),
            typology: 'STRUCTURING',
            title: `Outbound Structuring from ${node.id}`,
            summary: `${node.id} split $${Math.round(totalVol).toLocaleString()} across ${bestWindow.length} transactions just below the $${thresholds.reportingThreshold.toLocaleString()} CTR threshold.`,
            severity: scoreToSeverity(riskScore),
            riskScore,
            breakdown,
            accounts: involvedAccounts,
            transactionIds: bestWindow.map((t) => t.id),
            edgeKeys,
            totalVolume: totalVol,
            detectedAt: bestWindow[bestWindow.length - 1].timestamp,
          });
        }
      }
    }

    // Inbound smurfing (multiple senders depositing just below threshold into same beneficiary)
    const nearThresholdIn = node.inTxns.filter(
      (tx) => tx.amount >= floorAmt && tx.amount < thresholds.reportingThreshold
    );
    if (nearThresholdIn.length >= thresholds.structuringMinCount) {
      let bestWindow: Transaction[] = [];
      for (let i = 0; i < nearThresholdIn.length; i++) {
        const winStart = nearThresholdIn[i].tsMs;
        const win = nearThresholdIn.filter(
          (tx) => tx.tsMs >= winStart && tx.tsMs <= winStart + structWindowMs
        );
        if (win.length > bestWindow.length) {
          bestWindow = win;
        }
      }
      const uniqueSenders = new Set(bestWindow.map((t) => t.sender));
      if (bestWindow.length >= thresholds.structuringMinCount && uniqueSenders.size >= 2) {
        const totalVol = bestWindow.reduce((sum, t) => sum + t.amount, 0);
        if (totalVol > thresholds.reportingThreshold) {
          const basePts = 45;
          const senderBonus = Math.min(25, uniqueSenders.size * 6);
          const volBonus = totalVol >= thresholds.reportingThreshold * 2.5 ? 16 : 8;
          const riskScore = clampScore(basePts + senderBonus + volBonus);

          const involvedAccounts = Array.from(
            new Set([node.id, ...bestWindow.map((t) => t.sender)])
          );
          const edgeKeys = Array.from(
            new Set(bestWindow.map((t) => `${t.sender}->${t.receiver}`))
          );
          edgeKeys.forEach((k) => markEdgeTypology(k, 'STRUCTURING'));

          const breakdown: RuleContribution[] = [
            {
              rule: 'Coordinated Inbound Smurfing',
              points: basePts,
              detail: `${bestWindow.length} near-threshold deposits from ${uniqueSenders.size} distinct senders within ${thresholds.structuringWindowHours}h`,
            },
            {
              rule: 'Distinct Smurf Senders',
              points: senderBonus,
              detail: `${uniqueSenders.size} feeder accounts funneling into ${node.id}`,
            },
            {
              rule: 'Aggregate CTR Breach',
              points: volBonus,
              detail: `Combined $${Math.round(totalVol).toLocaleString()} exceeds ${(totalVol / thresholds.reportingThreshold).toFixed(1)}x reporting limit`,
            },
          ];

          addNodeContribution(
            node.id,
            'STRUCTURING',
            'Inbound Smurfing Target',
            riskScore,
            `Received ${bestWindow.length} near-threshold deposits ($${Math.round(totalVol).toLocaleString()})`
          );

          alerts.push({
            id: nextAlertId('SMF'),
            typology: 'STRUCTURING',
            title: `Inbound Smurfing into ${node.id}`,
            summary: `${uniqueSenders.size} senders deposited $${Math.round(totalVol).toLocaleString()} across ${bestWindow.length} just-below-threshold transfers into ${node.id}.`,
            severity: scoreToSeverity(riskScore),
            riskScore,
            breakdown,
            accounts: involvedAccounts,
            transactionIds: bestWindow.map((t) => t.id),
            edgeKeys,
            totalVolume: totalVol,
            detectedAt: bestWindow[bestWindow.length - 1].timestamp,
          });
        }
      }
    }
  }

  // =========================================================================
  // 2. VELOCITY SPIKES
  // =========================================================================
  const velWindowMs = thresholds.velocityWindowHours * 3600 * 1000;
  for (const node of nodeMap.values()) {
    const txns = node.allTxns;
    if (txns.length < thresholds.velocityMaxTxns) continue;

    let maxWin: Transaction[] = [];
    let maxVol = 0;
    for (let i = 0; i < txns.length; i++) {
      const start = txns[i].tsMs;
      const win = txns.filter((t) => t.tsMs >= start && t.tsMs <= start + velWindowMs);
      const vol = win.reduce((s, t) => s + t.amount, 0);
      if (win.length > maxWin.length || (win.length === maxWin.length && vol > maxVol)) {
        maxWin = win;
        maxVol = vol;
      }
    }

    const countBreach = maxWin.length >= thresholds.velocityMaxTxns;
    const volBreach = maxVol >= thresholds.velocityMaxVolume;

    if (countBreach || volBreach) {
      const countPts = countBreach
        ? Math.min(45, 25 + (maxWin.length - thresholds.velocityMaxTxns) * 5)
        : 12;
      const volPts = volBreach
        ? Math.min(40, 22 + Math.floor((maxVol - thresholds.velocityMaxVolume) / 15000) * 6)
        : 10;
      const burstRatio = txns.length > 0 ? maxWin.length / txns.length : 1;
      const burstPts = burstRatio >= 0.7 ? 12 : 5;
      const riskScore = clampScore(countPts + volPts + burstPts);

      const involvedAccounts = Array.from(
        new Set(maxWin.flatMap((t) => [t.sender, t.receiver]))
      );
      const edgeKeys = Array.from(
        new Set(maxWin.map((t) => `${t.sender}->${t.receiver}`))
      );
      edgeKeys.forEach((k) => markEdgeTypology(k, 'VELOCITY'));

      const breakdown: RuleContribution[] = [
        {
          rule: 'Transaction Frequency Burst',
          points: countPts,
          detail: `${maxWin.length} txns in ${thresholds.velocityWindowHours}h (limit: ${thresholds.velocityMaxTxns})`,
        },
        {
          rule: 'Rolling Window Volume',
          points: volPts,
          detail: `$${Math.round(maxVol).toLocaleString()} moved in ${thresholds.velocityWindowHours}h (limit: $${thresholds.velocityMaxVolume.toLocaleString()})`,
        },
        {
          rule: 'Temporal Concentration',
          points: burstPts,
          detail: `${(burstRatio * 100).toFixed(0)}% of account activity concentrated in peak window`,
        },
      ];

      addNodeContribution(
        node.id,
        'VELOCITY',
        'Velocity Spike',
        riskScore,
        `${maxWin.length} txns / $${Math.round(maxVol).toLocaleString()} in ${thresholds.velocityWindowHours}h`
      );

      alerts.push({
        id: nextAlertId('VEL'),
        typology: 'VELOCITY',
        title: `Velocity Spike on ${node.id}`,
        summary: `${node.id} executed ${maxWin.length} transfers totaling $${Math.round(maxVol).toLocaleString()} within a ${thresholds.velocityWindowHours}-hour burst window.`,
        severity: scoreToSeverity(riskScore),
        riskScore,
        breakdown,
        accounts: involvedAccounts,
        transactionIds: maxWin.map((t) => t.id),
        edgeKeys,
        totalVolume: maxVol,
        detectedAt: maxWin[maxWin.length - 1].timestamp,
      });
    }
  }

  // =========================================================================
  // 3. CIRCULAR MONEY-FLOW CYCLES (Deterministic DFS Cycle Detection)
  // =========================================================================
  const adj = new Map<string, string[]>();
  const sortedNodeIds = Array.from(nodeMap.keys()).sort();
  for (const id of sortedNodeIds) {
    const n = nodeMap.get(id)!;
    adj.set(id, Array.from(n.outSet).sort());
  }

  const foundCycleKeys = new Set<string>();
  const detectedCycles: string[][] = [];

  for (const startId of sortedNodeIds) {
    const path: string[] = [startId];
    const inPath = new Set<string>([startId]);

    const dfs = (curr: string) => {
      const neighbors = adj.get(curr) || [];
      for (const nxt of neighbors) {
        // Canonical pruning: only explore nodes >= startId to avoid duplicate rotations
        if (nxt < startId) continue;

        if (nxt === startId) {
          if (
            path.length >= thresholds.cycleMinLength &&
            path.length <= thresholds.cycleMaxLength
          ) {
            const key = path.join('->');
            if (!foundCycleKeys.has(key)) {
              foundCycleKeys.add(key);
              detectedCycles.push([...path]);
            }
          }
          continue;
        }

        if (!inPath.has(nxt) && path.length < thresholds.cycleMaxLength) {
          inPath.add(nxt);
          path.push(nxt);
          dfs(nxt);
          path.pop();
          inPath.delete(nxt);
        }
      }
    };

    dfs(startId);
  }

  for (const cycle of detectedCycles) {
    const cycleEdgeKeys: string[] = [];
    let minEdgeVol = Infinity;
    let totalCycleVol = 0;
    const txIds: string[] = [];

    for (let i = 0; i < cycle.length; i++) {
      const u = cycle[i];
      const v = cycle[(i + 1) % cycle.length];
      const eKey = `${u}->${v}`;
      cycleEdgeKeys.push(eKey);
      const edge = edgeMap.get(eKey);
      if (edge) {
        minEdgeVol = Math.min(minEdgeVol, edge.totalAmount);
        totalCycleVol += edge.totalAmount;
        txIds.push(...edge.txIds);
      }
    }

    if (minEdgeVol === Infinity || minEdgeVol < thresholds.cycleMinVolume) {
      continue;
    }

    cycleEdgeKeys.forEach((k) => markEdgeTypology(k, 'CYCLE'));

    const hopPts = Math.min(35, 18 + cycle.length * 4);
    const bottleneckPts = Math.min(40, 22 + Math.floor(minEdgeVol / 10000) * 6);
    const retentionRatio = totalCycleVol > 0 ? (minEdgeVol * cycle.length) / totalCycleVol : 0;
    const retentionPts = retentionRatio >= 0.75 ? 20 : 12;
    const riskScore = clampScore(hopPts + bottleneckPts + retentionPts);

    const cycleLabel = [...cycle, cycle[0]].join(' → ');
    const breakdown: RuleContribution[] = [
      {
        rule: 'Closed-Loop DFS Cycle',
        points: hopPts,
        detail: `${cycle.length}-hop circular path detected (${cycleLabel})`,
      },
      {
        rule: 'Minimum Loop Bottleneck Flow',
        points: bottleneckPts,
        detail: `$${Math.round(minEdgeVol).toLocaleString()} minimum leg volume (threshold: $${thresholds.cycleMinVolume.toLocaleString()})`,
      },
      {
        rule: 'Round-Trip Flow Retention',
        points: retentionPts,
        detail: `${(retentionRatio * 100).toFixed(1)}% flow symmetry across cycle legs`,
      },
    ];

    for (const acc of cycle) {
      addNodeContribution(
        acc,
        'CYCLE',
        'Circular Layering',
        Math.round(riskScore * 0.85),
        `Participant in ${cycle.length}-hop cycle ($${Math.round(minEdgeVol).toLocaleString()} min leg)`
      );
    }

    const latestTs =
      transactions
        .filter((t) => txIds.includes(t.id))
        .sort((a, b) => b.tsMs - a.tsMs)[0]?.timestamp ?? '';

    alerts.push({
      id: nextAlertId('CYC'),
      typology: 'CYCLE',
      title: `${cycle.length}-Hop Circular Flow (${cycle[0]} ↺)`,
      summary: `Funds routed in a closed ${cycle.length}-hop loop (${cycleLabel}) with $${Math.round(minEdgeVol).toLocaleString()} bottleneck flow.`,
      severity: scoreToSeverity(riskScore),
      riskScore,
      breakdown,
      accounts: cycle,
      transactionIds: Array.from(new Set(txIds)),
      edgeKeys: cycleEdgeKeys,
      totalVolume: totalCycleVol,
      detectedAt: latestTs,
    });
  }

  // =========================================================================
  // 4. FAN-OUT / FAN-IN MULE HUBS
  // =========================================================================
  for (const node of nodeMap.values()) {
    const inDeg = node.inSet.size;
    const outDeg = node.outSet.size;
    const isFanIn = inDeg >= thresholds.muleFanInThreshold;
    const isFanOut = outDeg >= thresholds.muleFanOutThreshold;

    if (!isFanIn && !isFanOut) continue;

    const maxFlow = Math.max(node.totalIn, node.totalOut);
    const minFlow = Math.min(node.totalIn, node.totalOut);
    const passThroughRatio = maxFlow > 0 ? minFlow / maxFlow : 0;

    // Bidirectional mule hub requires pass-through ratio; pure collector/distributor still flagged if high degree
    const isBidirectionalMule =
      isFanIn && isFanOut && passThroughRatio >= thresholds.mulePassThroughMinRatio;

    if (!isBidirectionalMule && inDeg < thresholds.muleFanInThreshold + 1 && outDeg < thresholds.muleFanOutThreshold + 1) {
      // Single-sided hub needs slightly stronger signal or pass-through
      if (passThroughRatio < thresholds.mulePassThroughMinRatio && !isFanIn && !isFanOut) continue;
    }

    const degreePts = Math.min(
      40,
      (isFanIn ? inDeg * 5 : 0) + (isFanOut ? outDeg * 5 : 0)
    );
    const passPts =
      passThroughRatio >= thresholds.mulePassThroughMinRatio
        ? Math.min(35, Math.round(passThroughRatio * 35))
        : 12;
    const bidirPts = isBidirectionalMule ? 20 : 8;
    const riskScore = clampScore(degreePts + passPts + bidirPts);

    const roleLabel = isBidirectionalMule
      ? 'Bidirectional Mule Hub'
      : isFanIn
      ? 'Fan-In Collector Hub'
      : 'Fan-Out Distributor Hub';

    const involvedAccounts = Array.from(
      new Set([node.id, ...node.inSet, ...node.outSet])
    );
    const edgeKeys = Array.from(
      new Set([
        ...Array.from(node.inSet).map((s) => `${s}->${node.id}`),
        ...Array.from(node.outSet).map((r) => `${node.id}->${r}`),
      ])
    );
    edgeKeys.forEach((k) => markEdgeTypology(k, 'MULE_HUB'));

    const breakdown: RuleContribution[] = [
      {
        rule: 'Counterparty Fan-In / Fan-Out Degree',
        points: degreePts,
        detail: `${inDeg} unique senders → ${node.id} → ${outDeg} unique recipients`,
      },
      {
        rule: 'Pass-Through Retention Ratio',
        points: passPts,
        detail: `${(passThroughRatio * 100).toFixed(1)}% pass-through ($${Math.round(node.totalIn).toLocaleString()} in / $${Math.round(node.totalOut).toLocaleString()} out)`,
      },
      {
        rule: 'Hub Topology Classification',
        points: bidirPts,
        detail: `${roleLabel} pattern`,
      },
    ];

    addNodeContribution(
      node.id,
      'MULE_HUB',
      roleLabel,
      riskScore,
      `Fan-in ${inDeg}, Fan-out ${outDeg}, ${(passThroughRatio * 100).toFixed(0)}% pass-through`
    );

    const txIds = node.allTxns.map((t) => t.id);
    alerts.push({
      id: nextAlertId('MUL'),
      typology: 'MULE_HUB',
      title: `${roleLabel}: ${node.id}`,
      summary: `${node.id} connects ${inDeg} inbound senders to ${outDeg} outbound recipients with ${(passThroughRatio * 100).toFixed(0)}% pass-through volume.`,
      severity: scoreToSeverity(riskScore),
      riskScore,
      breakdown,
      accounts: involvedAccounts,
      transactionIds: txIds,
      edgeKeys,
      totalVolume: node.totalIn + node.totalOut,
      detectedAt: node.allTxns[node.allTxns.length - 1]?.timestamp ?? '',
    });
  }

  // Sort alerts by riskScore descending, then id
  alerts.sort((a, b) => b.riskScore - a.riskScore || a.id.localeCompare(b.id));

  // Finalize nodes
  const nodes: GraphNode[] = Array.from(nodeMap.values())
    .map((n) => {
      const totalPts = n.breakdown.reduce((s, b) => s + b.points, 0);
      // Combine multiple typologies with diminishing marginal weight so multi-rule nodes hit 90-100
      const riskScore =
        n.breakdown.length === 0
          ? 0
          : clampScore(
              Math.max(...n.breakdown.map((b) => b.points)) +
                (n.breakdown.length > 1 ? Math.min(25, (totalPts - Math.max(...n.breakdown.map((b) => b.points))) * 0.35) : 0)
            );

      return {
        id: n.id,
        inDegree: n.inSet.size,
        outDegree: n.outSet.size,
        totalIn: n.totalIn,
        totalOut: n.totalOut,
        txCount: n.txCount,
        riskScore,
        typologies: Array.from(n.typologies),
        isCycleMember: n.isCycleMember,
        isMuleHub: n.isMuleHub,
        breakdown: n.breakdown,
      };
    })
    .sort((a, b) => b.riskScore - a.riskScore || a.id.localeCompare(b.id));

  const edges = Array.from(edgeMap.values());

  const stats: ScreeningStats = {
    totalTxns: transactions.length,
    totalVolume: transactions.reduce((s, t) => s + t.amount, 0),
    uniqueAccounts: nodes.length,
    flaggedAccounts: nodes.filter((n) => n.riskScore >= 35).length,
    criticalAlerts: alerts.filter((a) => a.severity === 'CRITICAL').length,
    cyclesDetected: alerts.filter((a) => a.typology === 'CYCLE').length,
    muleHubsDetected: alerts.filter((a) => a.typology === 'MULE_HUB').length,
    structuringRings: alerts.filter((a) => a.typology === 'STRUCTURING').length,
    velocitySpikes: alerts.filter((a) => a.typology === 'VELOCITY').length,
  };

  return { transactions, nodes, edges, alerts, stats };
}

// =========================================================================
// DETERMINISTIC SYNTHETIC DATA GENERATOR & CSV PARSER
// =========================================================================

function mulberry32(seed: number) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type ScenarioPreset =
  | 'MIXED_TYPOLOGIES'
  | 'STRUCTURING_RING'
  | 'CIRCULAR_LAYERING'
  | 'MULE_NETWORK';

export function generateSyntheticTransactions(preset: ScenarioPreset): Transaction[] {
  const rng = mulberry32(
    preset === 'MIXED_TYPOLOGIES'
      ? 4201
      : preset === 'STRUCTURING_RING'
      ? 7103
      : preset === 'CIRCULAR_LAYERING'
      ? 9011
      : 3347
  );
  const baseMs = Date.UTC(2026, 10, 15, 8, 0, 0);
  const txns: Transaction[] = [];
  let seq = 1;

  const pushTx = (
    offsetMinutes: number,
    sender: string,
    receiver: string,
    amount: number,
    channel = 'WIRE'
  ) => {
    const tsMs = baseMs + Math.round(offsetMinutes * 60 * 1000);
    txns.push({
      id: `TX-${String(seq++).padStart(4, '0')}`,
      timestamp: new Date(tsMs).toISOString(),
      tsMs,
      sender,
      receiver,
      amount: Math.round(amount * 100) / 100,
      currency: 'USD',
      channel,
    });
  };

  // Baseline legitimate commercial traffic
  const corpAccounts = [
    'ACME-CORP',
    'NORTH-LOGISTICS',
    'APEX-RETAIL',
    'METRO-PAYROLL',
    'SOLAR-GRID',
    'HARBOR-FREIGHT',
    'VANGUARD-MFG',
    'PACIFIC-SUPPLIES',
  ];
  for (let i = 0; i < 22; i++) {
    const sIdx = Math.floor(rng() * corpAccounts.length);
    let rIdx = Math.floor(rng() * corpAccounts.length);
    if (rIdx === sIdx) rIdx = (sIdx + 1) % corpAccounts.length;
    const amt = 1200 + rng() * 5200;
    pushTx(i * 95 + rng() * 40, corpAccounts[sIdx], corpAccounts[rIdx], amt, i % 2 === 0 ? 'ACH' : 'WIRE');
  }

  if (preset === 'MIXED_TYPOLOGIES' || preset === 'STRUCTURING_RING') {
    // Outbound structuring: SMURF-OPS-01 splits $37,400 into 4 just-below-$10k wires
    pushTx(120, 'SMURF-OPS-01', 'BRANCH-VAULT-A', 9450, 'CASH_DEP');
    pushTx(260, 'SMURF-OPS-01', 'BRANCH-VAULT-B', 9180, 'CASH_DEP');
    pushTx(410, 'SMURF-OPS-01', 'BRANCH-VAULT-C', 9620, 'WIRE');
    pushTx(580, 'SMURF-OPS-01', 'BRANCH-VAULT-A', 9150, 'WIRE');

    // Inbound smurfing into BENEFICIARY-X
    pushTx(640, 'FEEDER-01', 'BENEFICIARY-X', 8900, 'ACH');
    pushTx(710, 'FEEDER-02', 'BENEFICIARY-X', 9350, 'ACH');
    pushTx(800, 'FEEDER-03', 'BENEFICIARY-X', 9720, 'ACH');
    pushTx(890, 'FEEDER-04', 'BENEFICIARY-X', 8650, 'ACH');
  }

  if (preset === 'MIXED_TYPOLOGIES' || preset === 'CIRCULAR_LAYERING') {
    // 4-hop circular layering loop
    pushTx(920, 'SHELL-ALPHA', 'SHELL-BETA', 28500, 'SWIFT');
    pushTx(965, 'SHELL-BETA', 'SHELL-GAMMA', 27900, 'SWIFT');
    pushTx(1010, 'SHELL-GAMMA', 'SHELL-DELTA', 27400, 'WIRE');
    pushTx(1060, 'SHELL-DELTA', 'SHELL-ALPHA', 26800, 'WIRE');

    // 3-hop tight cycle
    pushTx(1120, 'OFFSHORE-01', 'OFFSHORE-02', 14200, 'CRYPTO_RAMP');
    pushTx(1150, 'OFFSHORE-02', 'OFFSHORE-03', 13900, 'CRYPTO_RAMP');
    pushTx(1190, 'OFFSHORE-03', 'OFFSHORE-01', 13500, 'WIRE');
  }

  if (preset === 'MIXED_TYPOLOGIES' || preset === 'MULE_NETWORK') {
    // Bidirectional Mule Hub: MULE-HUB-09 receives from 5 victims, fans out to 5 exit nodes within 2.5h
    const victims = ['VICTIM-101', 'VICTIM-102', 'VICTIM-103', 'VICTIM-104', 'VICTIM-105'];
    const exits = ['EXIT-WALLET-1', 'EXIT-WALLET-2', 'EXIT-WALLET-3', 'EXIT-WALLET-4', 'EXIT-WALLET-5'];
    victims.forEach((v, idx) => {
      pushTx(1300 + idx * 12, v, 'MULE-HUB-09', 6400 + idx * 350, 'INSTANT_PAY');
    });
    exits.forEach((ex, idx) => {
      pushTx(1375 + idx * 14, 'MULE-HUB-09', ex, 6100 + idx * 310, 'CRYPTO_RAMP');
    });
  }

  return txns.sort((a, b) => a.tsMs - b.tsMs);
}

export interface CsvParseResult {
  transactions: Transaction[];
  errors: string[];
}

export function parseTransactionsCsv(csvText: string): CsvParseResult {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) {
    return { transactions: [], errors: ['CSV must contain a header row and at least one transaction row.'] };
  }

  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase().replace(/^"|"$/g, ''));
  const findCol = (candidates: string[]) => headers.findIndex((h) => candidates.includes(h));

  const idxId = findCol(['tx_id', 'id', 'transaction_id', 'txn_id']);
  const idxTs = findCol(['timestamp', 'date', 'time', 'created_at']);
  const idxSender = findCol(['sender', 'from', 'source', 'originator', 'sender_id']);
  const idxReceiver = findCol(['receiver', 'to', 'target', 'beneficiary', 'receiver_id']);
  const idxAmount = findCol(['amount', 'amt', 'value', 'usd_amount']);
  const idxCurrency = findCol(['currency', 'ccy']);
  const idxChannel = findCol(['channel', 'rail', 'method', 'type']);

  if (idxSender === -1 || idxReceiver === -1 || idxAmount === -1) {
    return {
      transactions: [],
      errors: [
        'Missing required columns. Expected headers including: sender, receiver, amount (optional: tx_id, timestamp, currency, channel).',
      ],
    };
  }

  const transactions: Transaction[] = [];
  const errors: string[] = [];
  const fallbackBase = Date.UTC(2026, 10, 15, 9, 0, 0);

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
    const sender = cols[idxSender];
    const receiver = cols[idxReceiver];
    const rawAmt = Number(cols[idxAmount]?.replace(/[$,]/g, ''));

    if (!sender || !receiver || !Number.isFinite(rawAmt) || rawAmt <= 0) {
      errors.push(`Row ${i + 1}: invalid sender, receiver, or amount.`);
      continue;
    }

    let tsMs = fallbackBase + i * 600000;
    let timestamp = new Date(tsMs).toISOString();
    if (idxTs !== -1 && cols[idxTs]) {
      const parsed = Date.parse(cols[idxTs]);
      if (!Number.isNaN(parsed)) {
        tsMs = parsed;
        timestamp = new Date(parsed).toISOString();
      }
    }

    transactions.push({
      id: idxId !== -1 && cols[idxId] ? cols[idxId] : `CSV-${String(i).padStart(4, '0')}`,
      timestamp,
      tsMs,
      sender,
      receiver,
      amount: rawAmt,
      currency: idxCurrency !== -1 && cols[idxCurrency] ? cols[idxCurrency] : 'USD',
      channel: idxChannel !== -1 && cols[idxChannel] ? cols[idxChannel] : 'WIRE',
    });
  }

  return { transactions, errors };
}

export function exportSampleCsv(transactions: Transaction[]): string {
  const header = 'tx_id,timestamp,sender,receiver,amount,currency,channel';
  const rows = transactions.map(
    (t) => `${t.id},${t.timestamp},${t.sender},${t.receiver},${t.amount.toFixed(2)},${t.currency},${t.channel}`
  );
  return [header, ...rows].join('\n');
}
