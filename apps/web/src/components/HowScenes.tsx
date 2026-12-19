import type { SceneId } from '../landing/how.ts';

/**
 * The four small scenes of the "How it works" section, each drawn in squares on a 240 by 150 board: a wallet card on the left, a pool card on the right,
 * paper squares for money, a thin ring for the exit rule, a small square above the pool for its alarm (sage while quiet, crimson when it is on). The markup is
 * the scene's last frame, which is what shows without script and with reduced motion; the stylesheet animates it as a loop only while the script says the
 * scene is on screen (data-live). Position, size and colour of everything are the stylesheet's and the attributes' here: no style attribute.
 */

const PITCH = 16;
const SIZE = 10;
const cells = (ox: number): { c: number; r: number; x: number; y: number }[] => Array.from({ length: 9 }, (_, i) => ({ c: i % 3, r: Math.floor(i / 3), x: ox + (i % 3) * PITCH, y: 56 + Math.floor(i / 3) * PITCH }));

/** A card with its nine places for squares. */
function Card({ x, ox = x + 14, places = true }: { x: number; ox?: number; places?: boolean }) {
  return (
    <g className="how-static">
      <rect className="how-card" x={x} y={42} width={72} height={70} />
      {places && cells(ox).map((cell) => (
        <rect key={`${cell.c}${cell.r}`} className="how-cell" x={cell.x} y={cell.y} width={SIZE} height={SIZE} />
      ))}
    </g>
  );
}

const at = (ox: number, c: number, r: number): { x: number; y: number; width: number; height: number } => ({ x: ox + c * PITCH, y: 56 + r * PITCH, width: SIZE, height: SIZE });

/** The pool's alarm: a square above the pool, joined to it by a hairline. */
function Alarm({ hot }: { hot: boolean }) {
  return (
    <>
      <rect className="how-link how-static" x={185.5} y={28} width={1} height={14} />
      <rect className="how-alarm-sage" x={180} y={16} width={12} height={12} />
      <rect className="how-alarm-hot" x={180} y={16} width={12} height={12} data-on={hot ? '' : undefined} />
      <rect className="how-alarm-ping" x={180} y={16} width={12} height={12} />
    </>
  );
}

const WALLET = 32;
const POOL = 164;

function Key() {
  return (
    <svg className="how-svg" viewBox="9 8 228 114" aria-hidden="true" focusable="false">
      <g className="how-dyn">
        <rect className="how-card how-key-card" x={84} y={42} width={72} height={70} />
        {cells(98).map((cell) => (
          <rect key={`${cell.c}${cell.r}`} className={`how-cell how-key-cell how-key-cell-${'abc'[cell.r]}`} x={cell.x} y={cell.y} width={SIZE} height={SIZE} />
        ))}
        <rect className="how-key-paper" {...at(98, 0, 0)} />
        <rect className="how-key-hot" {...at(98, 0, 0)} />
      </g>
    </svg>
  );
}

function Supply() {
  return (
    <svg className="how-svg" viewBox="9 8 228 114" aria-hidden="true" focusable="false">
      <Card x={18} />
      <Card x={150} />
      <Alarm hot={false} />
      <g className="how-dyn">
        <rect className="how-sq" {...at(WALLET, 0, 1)} />
        <rect className="how-sq" {...at(WALLET, 1, 1)} />
        <rect className="how-sq how-fly how-out-a" {...at(WALLET, 2, 0)} />
        <rect className="how-sq how-fly how-out-b" {...at(WALLET, 1, 0)} />
        <rect className="how-sq how-fly how-out-c" {...at(WALLET, 0, 0)} />
        <rect className="how-sq how-fly how-out-d" {...at(WALLET, 2, 1)} />
        <rect className="how-ring how-ring-rule" x={144} y={36} width={84} height={82} pathLength={1} />
      </g>
    </svg>
  );
}

function AlarmScene() {
  return (
    <svg className="how-svg" viewBox="9 8 228 114" aria-hidden="true" focusable="false">
      <Card x={18} places={false} />
      <Card x={150} />
      <g className="how-static">
        <rect className="how-sq" {...at(POOL, 0, 0)} />
        <rect className="how-sq" {...at(POOL, 1, 0)} />
        <rect className="how-sq" {...at(POOL, 2, 0)} />
        <rect className="how-sq" {...at(POOL, 2, 1)} />
        <rect className="how-ring how-ring-quiet" x={144} y={36} width={84} height={82} />
        <line className="how-anchor" x1={30} y1={70.5} x2={84} y2={70.5} />
      </g>
      <g className="how-dyn">
        <rect className="how-line" x={30} y={70} width={26} height={2} />
        <rect className="how-line how-riser" x={55} y={70} width={2} height={32} />
        <rect className="how-line how-drop" x={57} y={70} width={27} height={2} />
        <Alarm hot />
      </g>
    </svg>
  );
}

function Exit() {
  return (
    <svg className="how-svg" viewBox="9 8 228 114" aria-hidden="true" focusable="false">
      <Card x={18} />
      <Card x={150} />
      <g className="how-static">
        <rect className="how-ring how-ring-quiet" x={144} y={36} width={84} height={82} />
      </g>
      <g className="how-dyn">
        <rect className="how-sq" {...at(WALLET, 0, 1)} />
        <rect className="how-sq" {...at(WALLET, 1, 1)} />
        <rect className="how-sq how-fly how-back-a" {...at(WALLET, 0, 0)} />
        <rect className="how-sq how-fly how-back-b" {...at(WALLET, 1, 0)} />
        <rect className="how-sq how-fly how-back-c" {...at(WALLET, 2, 0)} />
        <rect className="how-sq how-fly how-back-d" {...at(WALLET, 2, 1)} />
        <Alarm hot={false} />
      </g>
    </svg>
  );
}

export function Scene({ id }: { id: SceneId }) {
  return id === 'key' ? <Key /> : id === 'supply' ? <Supply /> : id === 'alarm' ? <AlarmScene /> : <Exit />;
}
