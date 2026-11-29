/** Detector score bar (0..1) with a visible threshold marker (default 0.50). */
export function ScoreBar({
  score = 0,
  threshold = 0.5,
  showValue = false,
  className = '',
}) {
  const numScore = Number(score);
  const value = Number.isFinite(numScore) ? Math.max(0, Math.min(1, numScore)) : 0;
  const numThreshold = Number(threshold);
  const safeThreshold = Number.isFinite(numThreshold)
    ? Math.max(0, Math.min(1, numThreshold))
    : 0.5;
  const isHigh = value >= safeThreshold;

  const bar = (
    <span
      className={['score-bar', className].filter(Boolean).join(' ')}
      role="img"
      aria-label={`Score ${value.toFixed(2)}; messages are removed from ${safeThreshold.toFixed(2)}`}
      data-score={value.toFixed(2)}
      data-threshold={safeThreshold.toFixed(2)}
    >
      <span
        className={`score-fill ${isHigh ? 'score-high' : 'score-low'}`}
        style={{ '--w': `${Math.max(1, value * 100)}%` }}
      />
      <span
        className="score-threshold"
        style={{ left: `${safeThreshold * 100}%` }}
        title={`Threshold ${safeThreshold.toFixed(2)}`}
      />
    </span>
  );

  if (!showValue) return bar;

  return (
    <span className="score-bar-with-value">
      {bar}
      <span className="score-value">{value.toFixed(2)}</span>
    </span>
  );
}

export default ScoreBar;
