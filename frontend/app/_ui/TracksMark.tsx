/** The Tracks logo: waveform bars on a rounded square. */
export function TracksMark({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" style={{ display: 'block' }}>
      <rect width="32" height="32" rx="7" fill="var(--tr-signal)" />
      {[
        [7, 12, 8],
        [12, 8, 16],
        [17, 5, 22],
        [22, 10, 12],
      ].map(([x, y, h]) => (
        <rect key={x} x={x} y={y} width="3" height={h} rx="1.5" fill="#ffffff" />
      ))}
    </svg>
  );
}
