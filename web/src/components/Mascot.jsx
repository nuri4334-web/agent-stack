// Original Agent Stack mascot: a friendly forest-green robot with lime accents and a shield on its chest.
// Hand-drawn inline SVG, no image file. Colors come from CSS variables (see theme.css `--mascot-*`).
// Poses: 'wave' (greeting), 'shield' (holds a big shield; sign-in), 'celebrate' (arms up with an envelope; invite).

const MASCOT_POSES = ['wave', 'shield', 'celebrate'];

function Sparkle({ x, y, s = 1 }) {
  return (
    <path
      className="mascot-spark"
      transform={`translate(${x} ${y}) scale(${s})`}
      d="M0 -9 L2.4 -2.4 L9 0 L2.4 2.4 L0 9 L-2.4 2.4 L-9 0 L-2.4 -2.4 Z"
    />
  );
}

function Arms({ pose }) {
  if (pose === 'celebrate') {
    return (
      <>
        <path className="mascot-limb" d="M74 150 Q30 150 24 112" />
        <path className="mascot-limb" d="M146 150 Q190 150 196 112" />
        <circle className="mascot-hand" cx="24" cy="104" r="10" />
        <circle className="mascot-hand" cx="196" cy="104" r="10" />
        <circle className="mascot-cuff" cx="25" cy="120" r="4.5" />
        <circle className="mascot-cuff" cx="195" cy="120" r="4.5" />
      </>
    );
  }
  if (pose === 'shield') {
    return (
      <>
        <path className="mascot-limb" d="M74 150 Q46 142 44 112" />
        <circle className="mascot-hand" cx="44" cy="104" r="10" />
        <circle className="mascot-cuff" cx="44" cy="121" r="4.5" />
        <path className="mascot-limb" d="M146 152 Q158 168 156 182" />
      </>
    );
  }
  return (
    <>
      <path className="mascot-limb" d="M74 150 Q56 168 60 188" />
      <circle className="mascot-hand" cx="60" cy="193" r="9" />
      <path className="mascot-limb" d="M146 150 Q178 144 180 112" />
      <circle className="mascot-hand" cx="180" cy="104" r="10" />
      <circle className="mascot-cuff" cx="180" cy="122" r="4.5" />
    </>
  );
}

/** The mascot. Decorative by default (aria-hidden); pass `title` to give it an accessible name. */
export default function Mascot({ pose = 'wave', size = 200, title, className = '', backdrop = false }) {
  const safePose = MASCOT_POSES.includes(pose) ? pose : 'wave';
  const width = size;
  const height = (size * 240) / 220;
  return (
    <span className={['mascot', `mascot-${safePose}`, backdrop ? 'mascot-backdrop' : '', className].filter(Boolean).join(' ')}>
      <svg
        viewBox="0 0 220 240"
        width={width}
        height={height}
        role={title ? 'img' : undefined}
        aria-hidden={title ? undefined : 'true'}
        focusable="false"
      >
        {title && <title>{title}</title>}
        <ellipse className="mascot-ground" cx="110" cy="228" rx="64" ry="8" />
        {safePose === 'celebrate' && (
          <g className="mascot-envelope">
            <rect x="46" y="176" width="128" height="50" rx="8" />
            <path d="M48 180 L110 214 L172 180" />
            <circle cx="110" cy="203" r="11" className="mascot-seal" />
            <path d="M104.5 200.5 h11 v7 h-11 z M104.5 200.5 l5.5 4 5.5 -4" className="mascot-seal-mark" />
          </g>
        )}
        {safePose !== 'celebrate' && (
          <>
            <rect className="mascot-foot" x="76" y="212" width="32" height="14" rx="7" />
            <rect className="mascot-foot" x="112" y="212" width="32" height="14" rx="7" />
            <rect className="mascot-leg" x="86" y="190" width="14" height="26" rx="6" />
            <rect className="mascot-leg" x="120" y="190" width="14" height="26" rx="6" />
          </>
        )}
        <Arms pose={safePose} />
        <rect className="mascot-body" x="70" y="126" width="80" height="72" rx="30" />
        <path
          className="mascot-chest"
          d="M110 140 L126 146 V158 C126 168 119 176 110 180 C101 176 94 168 94 158 V146 Z"
        />
        <path className="mascot-chest-check" d="M103 159 L108.5 164.5 L118 153" />
        <path className="mascot-band" d="M80 190 Q110 200 140 190" />
        <rect className="mascot-ear" x="38" y="80" width="18" height="34" rx="9" />
        <rect className="mascot-ear" x="164" y="80" width="18" height="34" rx="9" />
        <rect className="mascot-head" x="52" y="48" width="116" height="86" rx="36" />
        <rect className="mascot-visor" x="66" y="62" width="88" height="58" rx="26" />
        <path className="mascot-eye" d="M84 94 Q92 82 100 94" />
        <path className="mascot-eye" d="M120 94 Q128 82 136 94" />
        <path className="mascot-mouth" d="M101 106 Q110 112 119 106" />
        <line className="mascot-antenna" x1="110" y1="48" x2="110" y2="32" />
        <circle className="mascot-bulb" cx="110" cy="26" r="8" />
        {safePose === 'shield' && (
          <g className="mascot-big-shield">
            <path d="M160 140 L196 153 V178 C196 200 181 216 160 224 C139 216 124 200 124 178 V153 Z" />
            <path className="mascot-big-check" d="M146 180 L156 190 L175 168" />
          </g>
        )}
        {safePose === 'wave' && (
          <>
            <Sparkle x={196} y={64} s={1.1} />
            <Sparkle x={210} y={86} s={0.7} />
            <Sparkle x={26} y={96} s={0.8} />
          </>
        )}
        {safePose === 'celebrate' && (
          <>
            <path className="mascot-burst" d="M30 70 L40 78 M22 92 L34 94 M190 70 L180 78 M198 92 L186 94" />
            <Sparkle x={110} y={10} s={0.8} />
          </>
        )}
        {safePose === 'shield' && <path className="mascot-burst" d="M22 80 L34 86 M26 62 L34 72 M18 100 L30 100" />}
      </svg>
    </span>
  );
}
