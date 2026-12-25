interface RmseSparklineProps {
  history: number[];
}

export function RmseSparkline({ history }: RmseSparklineProps) {
  const width = 280;
  const height = 84;
  const padL = 34;
  const padR = 8;
  const padT = 8;
  const padB = 18;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const hasData = history.length > 0;
  const maxVal = hasData ? Math.max(...history, 0.001) : 0.3;
  const minVal = hasData ? Math.min(...history, 0) : 0;
  const span = Math.max(1e-5, maxVal - minVal);
  const yMax = maxVal + span * 0.08;
  const yMin = Math.max(0, minVal - span * 0.06);
  const ySpan = Math.max(1e-5, yMax - yMin);

  const coords = history.map((val, idx) => {
    const x =
      history.length === 1
        ? padL + plotW * 0.5
        : padL + (idx / (history.length - 1)) * plotW;
    const y = padT + (1 - (val - yMin) / ySpan) * plotH;
    return { x, y, val };
  });

  const linePath = coords
    .map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
    .join(' ');

  const areaPath =
    coords.length > 1
      ? `${linePath} L${coords[coords.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${coords[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`
      : '';

  const last = coords[coords.length - 1];
  const latestVal = hasData ? history[history.length - 1] : null;
  const initialVal = hasData ? history[0] : null;

  return (
    <div className="sparkline-wrap" id="icp-sparkline-card">
      <div className="sparkline-head">
        <span>RMSE 收敛曲线</span>
        <span className="mono" style={{ color: 'var(--text-secondary)' }}>
          {latestVal !== null && initialVal !== null
            ? `${initialVal.toFixed(4)} → ${latestVal.toFixed(4)}`
            : '等待迭代'}
        </span>
      </div>
      <svg
        className="sparkline-svg"
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        role="img"
        aria-label="ICP RMSE 收敛折线图"
      >
        <defs>
          <linearGradient id="rmseFillGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#e5a93c" stopOpacity="0.26" />
            <stop offset="100%" stopColor="#e5a93c" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* Horizontal hairline grid */}
        {[0, 0.5, 1].map((t) => {
          const y = padT + t * plotH;
          const labelVal = yMax - t * ySpan;
          return (
            <g key={t}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke="rgba(255,255,255,0.08)"
                strokeWidth="1"
              />
              <text
                x={padL - 4}
                y={y + 3}
                textAnchor="end"
                fill="rgba(255,255,255,0.42)"
                fontSize="8"
                fontFamily="JetBrains Mono, monospace"
              >
                {labelVal.toFixed(labelVal < 0.01 ? 4 : 2)}
              </text>
            </g>
          );
        })}

        {/* Baseline axis labels */}
        <text
          x={padL}
          y={height - 4}
          textAnchor="start"
          fill="rgba(255,255,255,0.38)"
          fontSize="8"
          fontFamily="JetBrains Mono, monospace"
        >
          0
        </text>
        <text
          x={width - padR}
          y={height - 4}
          textAnchor="end"
          fill="rgba(255,255,255,0.38)"
          fontSize="8"
          fontFamily="JetBrains Mono, monospace"
        >
          {history.length > 0 ? `iter ${history.length}` : 'iter —'}
        </text>

        {areaPath && <path d={areaPath} fill="url(#rmseFillGrad)" />}
        {linePath && (
          <path
            d={linePath}
            fill="none"
            stroke="#e5a93c"
            strokeWidth="1.75"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}
        {last && (
          <circle
            cx={last.x}
            cy={last.y}
            r="3"
            fill="#e5a93c"
            stroke="#0e1116"
            strokeWidth="1.2"
          />
        )}
      </svg>
    </div>
  );
}
