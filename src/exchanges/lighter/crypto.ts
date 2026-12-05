// Pure-TS port of elliottech/poseidon_crypto.
// Do not edit the arithmetic: it is pinned by the poseidon_crypto vectors in __tests__/crypto.test.ts.

import crypto from 'crypto';

/**
 * Lighter(zkLighter) 서명용 암호 프리미티브 — 순수 TypeScript(BigInt) 구현.
 *
 * Lighter 는 EIP-712 가 아니라 자체 스킴으로 트랜잭션을 서명한다. 공식 서명기는 Go 로 작성돼
 * 네이티브 라이브러리/WASM 으로 배포되는데, 이 리포는 단일 실행 파일로 패키징되므로
 * 바이너리 자산 없이 동작하도록 공식 레퍼런스(github.com/elliottech/poseidon_crypto)를 그대로 옮겼다.
 *
 *   - Goldilocks 소수체 F_p (p = 2^64 − 2^32 + 1)
 *   - 5차 확장체 F_{p^5} = F_p[X] / (X^5 − 3)
 *   - ECgFp5 곡선 — 소수 위수 군(코팩터 없음), 원소가 F_{p^5} 값 하나로 정규 인코딩된다
 *   - Poseidon2 해시 (폭 12, rate 8, S-box x^7, 전체 8 + 부분 22 라운드)
 *   - Schnorr 서명: r = k·G, e = H(r ‖ H(m)), s = k − e·sk (mod n). 서명 = s(40B LE) ‖ e(40B LE)
 *
 * 검증 근거 (수정 시 반드시 다시 돌릴 것):
 *   - 기준 구현의 고정 벡터(Poseidon2·곡선·Schnorr) 대조
 *   - backtest/lighter-signing-crosscheck.ts — 공식 서명기와 해시·서명 교차 검증
 *
 * ⚠ BigInt 연산은 상수 시간이 아니다. 봇이 로컬에서 자기 키로 서명하는 용도 전제이며,
 *   남의 입력으로 서명 시간을 원격 측정당하는 서비스 형태로는 쓰지 말 것.
 */

// ─── Goldilocks 소수체 ────────────────────────────────────────────────

export const GL_P = 0xffffffff00000001n;

// 모든 원소는 정규형 [0, p) 로 유지한다 — 아래 연산은 정규형 입력을 전제한다
export const glAdd = (a: bigint, b: bigint): bigint => {
  const s = a + b;
  return s >= GL_P ? s - GL_P : s;
};

export const glSub = (a: bigint, b: bigint): bigint =>
  a >= b ? a - b : a - b + GL_P;

export const glMul = (a: bigint, b: bigint): bigint => (a * b) % GL_P;

export const glNeg = (a: bigint): bigint => (a === 0n ? 0n : GL_P - a);

export function glPow(base: bigint, exp: bigint): bigint {
  let result = 1n;
  let cur = base % GL_P;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * cur) % GL_P;
    cur = (cur * cur) % GL_P;
    e >>= 1n;
  }
  return result;
}

// 0 의 역원은 0 으로 정의한다 (레퍼런스의 InverseOrZero 와 동일)
export const glInvOrZero = (a: bigint): bigint =>
  a === 0n ? 0n : glPow(a, GL_P - 2n);

const GL_TWO_ADICITY = 32n;
const GL_POWER_OF_TWO_GENERATOR = 7277203076849721926n;

/** 제곱근 (Tonelli–Shanks). 비제곱잉여면 null */
export function glSqrt(a: bigint): bigint | null {
  if (a === 0n) return 0n;
  // 오일러 판정: a^((p-1)/2) == 1 이어야 제곱잉여
  if (glPow(a, (GL_P - 1n) >> 1n) !== 1n) return null;

  const t = (GL_P - 1n) >> GL_TWO_ADICITY;
  let z = GL_POWER_OF_TWO_GENERATOR;
  let w = glPow(a, (t - 1n) >> 1n);
  let x = glMul(a, w);
  let b = glMul(x, w);
  let v = GL_TWO_ADICITY;

  while (b !== 1n) {
    let k = 0n;
    let b2k = b;
    while (b2k !== 1n) {
      b2k = glMul(b2k, b2k);
      k += 1n;
    }
    const j = v - k - 1n;
    w = z;
    for (let n = 0n; n < j; n += 1n) w = glMul(w, w);
    z = glMul(w, w);
    b = glMul(b, z);
    x = glMul(x, w);
    v = k;
  }
  return x;
}

// ─── 5차 확장체 F_{p^5} ───────────────────────────────────────────────

export type Fp5 = readonly [bigint, bigint, bigint, bigint, bigint];

export const FP5_ZERO: Fp5 = [0n, 0n, 0n, 0n, 0n];
export const FP5_ONE: Fp5 = [1n, 0n, 0n, 0n, 0n];

// X^5 = 3, 프로베니우스용 5차 단위근
const FP5_DTH_ROOT = 1041288259238279555n;
const FROB_POWERS = (count: number): bigint[] => {
  let z0 = FP5_DTH_ROOT;
  for (let i = 1; i < count; i++) z0 = glMul(FP5_DTH_ROOT, z0);
  const out = [1n];
  for (let i = 1; i < 5; i++) out.push(glMul(out[i - 1], z0));
  return out;
};
const FROB1 = FROB_POWERS(1);
const FROB2 = FROB_POWERS(2);

export const fp5Equals = (a: Fp5, b: Fp5): boolean =>
  a[0] === b[0] &&
  a[1] === b[1] &&
  a[2] === b[2] &&
  a[3] === b[3] &&
  a[4] === b[4];

export const fp5IsZero = (a: Fp5): boolean =>
  a[0] === 0n && a[1] === 0n && a[2] === 0n && a[3] === 0n && a[4] === 0n;

export const fp5Add = (a: Fp5, b: Fp5): Fp5 => [
  glAdd(a[0], b[0]),
  glAdd(a[1], b[1]),
  glAdd(a[2], b[2]),
  glAdd(a[3], b[3]),
  glAdd(a[4], b[4]),
];

export const fp5Sub = (a: Fp5, b: Fp5): Fp5 => [
  glSub(a[0], b[0]),
  glSub(a[1], b[1]),
  glSub(a[2], b[2]),
  glSub(a[3], b[3]),
  glSub(a[4], b[4]),
];

export const fp5Neg = (a: Fp5): Fp5 => [
  glNeg(a[0]),
  glNeg(a[1]),
  glNeg(a[2]),
  glNeg(a[3]),
  glNeg(a[4]),
];

export const fp5Double = (a: Fp5): Fp5 => fp5Add(a, a);

// 계수별로 곱을 모두 더한 뒤 한 번만 줄인다 (BigInt 라 중간 오버플로 없음)
export function fp5Mul(a: Fp5, b: Fp5): Fp5 {
  const [a0, a1, a2, a3, a4] = a;
  const [b0, b1, b2, b3, b4] = b;
  return [
    (a0 * b0 + 3n * (a1 * b4 + a2 * b3 + a3 * b2 + a4 * b1)) % GL_P,
    (a0 * b1 + a1 * b0 + 3n * (a2 * b4 + a3 * b3 + a4 * b2)) % GL_P,
    (a0 * b2 + a1 * b1 + a2 * b0 + 3n * (a3 * b4 + a4 * b3)) % GL_P,
    (a0 * b3 + a1 * b2 + a2 * b1 + a3 * b0 + 3n * (a4 * b4)) % GL_P,
    (a0 * b4 + a1 * b3 + a2 * b2 + a3 * b1 + a4 * b0) % GL_P,
  ];
}

export function fp5Square(a: Fp5): Fp5 {
  const [a0, a1, a2, a3, a4] = a;
  return [
    (a0 * a0 + 6n * (a1 * a4 + a2 * a3)) % GL_P,
    (2n * a0 * a1 + 6n * a2 * a4 + 3n * a3 * a3) % GL_P,
    (2n * a0 * a2 + a1 * a1 + 6n * a3 * a4) % GL_P,
    (2n * (a0 * a3 + a1 * a2) + 3n * a4 * a4) % GL_P,
    (2n * (a0 * a4 + a1 * a3) + a2 * a2) % GL_P,
  ];
}

// 기저체 스칼라 곱
export const fp5Scale = (a: Fp5, k: bigint): Fp5 => [
  (a[0] * k) % GL_P,
  (a[1] * k) % GL_P,
  (a[2] * k) % GL_P,
  (a[3] * k) % GL_P,
  (a[4] * k) % GL_P,
];

// (k·X) 를 곱한다 — 곡선 상수 B = 263·X 계열 전용 지름길. X^5 = 3 이므로 계수가 한 칸씩 밀린다
const fp5MulKX = (a: Fp5, k: bigint): Fp5 => [
  (3n * k * a[4]) % GL_P,
  (k * a[0]) % GL_P,
  (k * a[1]) % GL_P,
  (k * a[2]) % GL_P,
  (k * a[3]) % GL_P,
];

const fp5Frob = (x: Fp5, powers: bigint[]): Fp5 => [
  x[0],
  glMul(x[1], powers[1]),
  glMul(x[2], powers[2]),
  glMul(x[3], powers[3]),
  glMul(x[4], powers[4]),
];

export const fp5Frobenius = (x: Fp5): Fp5 => fp5Frob(x, FROB1);
const fp5Frobenius2 = (x: Fp5): Fp5 => fp5Frob(x, FROB2);

// a · f 의 상수항만 (노름 계산용)
const fp5MulConstTerm = (a: Fp5, f: Fp5): bigint =>
  (a[0] * f[0] + 3n * (a[1] * f[4] + a[2] * f[3] + a[3] * f[2] + a[4] * f[1])) %
  GL_P;

/** 역원 (0 이면 0). a^(p^4+p^3+p^2+p) 를 프로베니우스로 구하고 노름의 역원을 곱한다 */
export function fp5InvOrZero(a: Fp5): Fp5 {
  if (fp5IsZero(a)) return FP5_ZERO;
  const d = fp5Frobenius(a);
  const e = fp5Mul(d, fp5Frobenius(d));
  const f = fp5Mul(e, fp5Frobenius2(e));
  const norm = fp5MulConstTerm(a, f);
  return fp5Scale(f, glInvOrZero(norm));
}

const fp5ExpPowerOf2 = (x: Fp5, power: number): Fp5 => {
  let res = x;
  for (let i = 0; i < power; i++) res = fp5Square(res);
  return res;
};

/** 제곱근. 없으면 null (부호는 정규화하지 않는다 — fp5CanonicalSqrt 참고) */
export function fp5Sqrt(x: Fp5): Fp5 | null {
  const v = fp5ExpPowerOf2(x, 31);
  const d = fp5Mul(fp5Mul(x, fp5ExpPowerOf2(v, 32)), fp5InvOrZero(v));
  const e = fp5Frobenius(fp5Mul(d, fp5Frobenius2(d)));
  const f = fp5Square(e);
  const g = fp5MulConstTerm(x, f);
  const s = glSqrt(g);
  if (s === null) return null;
  return fp5Scale(fp5InvOrZero(e), s);
}

// 레퍼런스의 Sgn0 — 첫 비영 계수가 짝수면 true
function fp5Sgn0(x: Fp5): boolean {
  let sign = false;
  let zero = true;
  for (const limb of x) {
    const signI = (limb & 1n) === 0n;
    const zeroI = limb === 0n;
    sign = sign || (zero && signI);
    zero = zero && zeroI;
  }
  return sign;
}

export function fp5CanonicalSqrt(x: Fp5): Fp5 | null {
  const s = fp5Sqrt(x);
  if (s === null) return null;
  return fp5Sgn0(s) ? fp5Neg(s) : s;
}

/** 르장드르 기호: 제곱잉여 1, 비제곱잉여 p−1, 0 이면 0 */
export function fp5Legendre(x: Fp5): bigint {
  const frob1 = fp5Frobenius(x);
  const frob2 = fp5Frobenius(frob1);
  const frob1x2 = fp5Mul(frob1, frob2);
  const frob2of = fp5Frobenius2(frob1x2);
  // x^(1+p+p^2+p^3+p^4) 는 기저체 원소 — 상수항만 필요
  const xr = fp5MulConstTerm(fp5Mul(x, frob1x2), frob2of);
  return glPow(xr, (GL_P - 1n) >> 1n);
}

export function fp5ToBytes(e: Fp5): Buffer {
  const out = Buffer.alloc(40);
  for (let i = 0; i < 5; i++) out.writeBigUInt64LE(e[i], i * 8);
  return out;
}

/** 40바이트 리틀엔디언 → F_{p^5}. 각 limb 가 정규형(< p)이 아니면 거부한다 */
export function fp5FromBytes(bytes: Uint8Array): Fp5 {
  if (bytes.length !== 40) {
    throw new Error(`❌ Fp5 expects 40 bytes, got ${bytes.length}`);
  }
  const buf = Buffer.from(bytes);
  const limbs: bigint[] = [];
  for (let i = 0; i < 5; i++) {
    const limb = buf.readBigUInt64LE(i * 8);
    if (limb >= GL_P) {
      throw new Error(`❌ Fp5 limb ${i} is not canonical (>= field order)`);
    }
    limbs.push(limb);
  }
  return limbs as unknown as Fp5;
}

// ─── Poseidon2 (Goldilocks, 폭 12) ────────────────────────────────────

const P2_WIDTH = 12;
const P2_RATE = 8;
const P2_ROUNDS_F_HALF = 4;
const P2_ROUNDS_P = 22;

const P2_EXTERNAL_CONSTANTS: bigint[][] = [
  [
    15492826721047263190n,
    11728330187201910315n,
    8836021247773420868n,
    16777404051263952451n,
    5510875212538051896n,
    6173089941271892285n,
    2927757366422211339n,
    10340958981325008808n,
    8541987352684552425n,
    9739599543776434497n,
    15073950188101532019n,
    12084856431752384512n,
  ],
  [
    4584713381960671270n,
    8807052963476652830n,
    54136601502601741n,
    4872702333905478703n,
    5551030319979516287n,
    12889366755535460989n,
    16329242193178844328n,
    412018088475211848n,
    10505784623379650541n,
    9758812378619434837n,
    7421979329386275117n,
    375240370024755551n,
  ],
  [
    3331431125640721931n,
    15684937309956309981n,
    578521833432107983n,
    14379242000670861838n,
    17922409828154900976n,
    8153494278429192257n,
    15904673920630731971n,
    11217863998460634216n,
    3301540195510742136n,
    9937973023749922003n,
    3059102938155026419n,
    1895288289490976132n,
  ],
  [
    5580912693628927540n,
    10064804080494788323n,
    9582481583369602410n,
    10186259561546797986n,
    247426333829703916n,
    13193193905461376067n,
    6386232593701758044n,
    17954717245501896472n,
    1531720443376282699n,
    2455761864255501970n,
    11234429217864304495n,
    4746959618548874102n,
  ],
  [
    13571697342473846203n,
    17477857865056504753n,
    15963032953523553760n,
    16033593225279635898n,
    14252634232868282405n,
    8219748254835277737n,
    7459165569491914711n,
    15855939513193752003n,
    16788866461340278896n,
    7102224659693946577n,
    3024718005636976471n,
    13695468978618890430n,
  ],
  [
    8214202050877825436n,
    2670727992739346204n,
    16259532062589659211n,
    11869922396257088411n,
    3179482916972760137n,
    13525476046633427808n,
    3217337278042947412n,
    14494689598654046340n,
    15837379330312175383n,
    8029037639801151344n,
    2153456285263517937n,
    8301106462311849241n,
  ],
  [
    13294194396455217955n,
    17394768489610594315n,
    12847609130464867455n,
    14015739446356528640n,
    5879251655839607853n,
    9747000124977436185n,
    8950393546890284269n,
    10765765936405694368n,
    14695323910334139959n,
    16366254691123000864n,
    15292774414889043182n,
    10910394433429313384n,
  ],
  [
    17253424460214596184n,
    3442854447664030446n,
    3005570425335613727n,
    10859158614900201063n,
    9763230642109343539n,
    6647722546511515039n,
    909012944955815706n,
    18101204076790399111n,
    11588128829349125809n,
    15863878496612806566n,
    5201119062417750399n,
    176665553780565743n,
  ],
];

const P2_INTERNAL_CONSTANTS: bigint[] = [
  11921381764981422944n,
  10318423381711320787n,
  8291411502347000766n,
  229948027109387563n,
  9152521390190983261n,
  7129306032690285515n,
  15395989607365232011n,
  8641397269074305925n,
  17256848792241043600n,
  6046475228902245682n,
  12041608676381094092n,
  12785542378683951657n,
  14546032085337914034n,
  3304199118235116851n,
  16499627707072547655n,
  10386478025625759321n,
  13475579315436919170n,
  16042710511297532028n,
  1411266850385657080n,
  9024840976168649958n,
  14047056970978379368n,
  838728605080212101n,
];

const P2_MATRIX_DIAG: bigint[] = [
  0xc3b6c08e23ba9300n,
  0xd84b5de94a324fb6n,
  0x0d0c371c5b35b84fn,
  0x7964f570e7188037n,
  0x5daf18bbd996604bn,
  0x6743bc47b9595257n,
  0x5528b9362c59bb70n,
  0xac45e25b7127b68bn,
  0xa2077d7dfbb606b5n,
  0xf3faac6faee378aen,
  0x0c6388b51545e883n,
  0xd27dbb6944917b60n,
];

const p2Sbox = (x: bigint): bigint => {
  const x2 = (x * x) % GL_P;
  const x4 = (x2 * x2) % GL_P;
  const x3 = (x * x2) % GL_P;
  return (x3 * x4) % GL_P;
};

// 4원소 묶음마다 circ(2,3,1,1) 을 곱하고, 같은 자리(mod 4)끼리의 합을 더한다. rc 가 있으면 함께 더한다
function p2ExternalLinear(s: bigint[], rc?: bigint[]): void {
  for (let i = 0; i < P2_WIDTH; i += 4) {
    const s0 = s[i];
    const s1 = s[i + 1];
    const s2 = s[i + 2];
    const s3 = s[i + 3];
    const sum = s0 + s1 + s2 + s3;
    s[i] = sum + s0 + 2n * s1; // 2s0 + 3s1 + s2 + s3
    s[i + 1] = sum + s1 + 2n * s2; // s0 + 2s1 + 3s2 + s3
    s[i + 2] = sum + s2 + 2n * s3; // s0 + s1 + 2s2 + 3s3
    s[i + 3] = sum + s3 + 2n * s0; // 3s0 + s1 + s2 + 2s3
  }
  const sums = [
    s[0] + s[4] + s[8],
    s[1] + s[5] + s[9],
    s[2] + s[6] + s[10],
    s[3] + s[7] + s[11],
  ];
  for (let i = 0; i < P2_WIDTH; i++) {
    s[i] = (s[i] + sums[i & 3] + (rc ? rc[i] : 0n)) % GL_P;
  }
}

/** Poseidon2 순열 (제자리 갱신). 입력은 길이 12 */
export function poseidon2Permute(s: bigint[]): void {
  if (s.length !== P2_WIDTH) {
    throw new Error(`❌ Poseidon2 state must have ${P2_WIDTH} elements`);
  }
  for (let i = 0; i < P2_WIDTH; i++) s[i] %= GL_P;

  // 앞쪽 전체 라운드 4회: (선형층) → [+RC, S-box, 선형층] × 4
  p2ExternalLinear(s, P2_EXTERNAL_CONSTANTS[0]);
  for (let r = 1; r <= P2_ROUNDS_F_HALF; r++) {
    for (let i = 0; i < P2_WIDTH; i++) s[i] = p2Sbox(s[i]);
    p2ExternalLinear(
      s,
      r < P2_ROUNDS_F_HALF ? P2_EXTERNAL_CONSTANTS[r] : undefined,
    );
  }

  // 부분 라운드 22회: s[0] 에만 +RC 와 S-box, 이어서 내부 선형층(대각 + 전체 합)
  for (let r = 0; r < P2_ROUNDS_P; r++) {
    s[0] = p2Sbox((s[0] + P2_INTERNAL_CONSTANTS[r]) % GL_P);
    let sum = 0n;
    for (let i = 0; i < P2_WIDTH; i++) sum += s[i];
    for (let i = 0; i < P2_WIDTH; i++) {
      s[i] = (s[i] * P2_MATRIX_DIAG[i] + sum) % GL_P;
    }
  }

  // 뒤쪽 전체 라운드 4회: [+RC, S-box, 선형층] × 4
  for (let r = P2_ROUNDS_F_HALF; r < 2 * P2_ROUNDS_F_HALF; r++) {
    const rc = P2_EXTERNAL_CONSTANTS[r];
    for (let i = 0; i < P2_WIDTH; i++) s[i] = p2Sbox((s[i] + rc[i]) % GL_P);
    p2ExternalLinear(s);
  }
}

/**
 * 스펀지 해시 (패딩 없음, rate 칸을 **덮어쓰는** plonky2 방식).
 * 마지막 블록이 rate 보다 짧으면 나머지 칸은 직전 순열 결과를 그대로 둔다.
 */
export function poseidon2HashNToM(
  input: readonly bigint[],
  numOutputs: number,
): bigint[] {
  const state: bigint[] = new Array(P2_WIDTH).fill(0n);
  for (let i = 0; i < input.length; i += P2_RATE) {
    for (let j = 0; j < P2_RATE && i + j < input.length; j++) {
      state[j] = input[i + j] % GL_P;
    }
    poseidon2Permute(state);
  }
  const outputs: bigint[] = [];
  for (;;) {
    for (let i = 0; i < P2_RATE; i++) {
      outputs.push(state[i]);
      if (outputs.length === numOutputs) return outputs;
    }
    poseidon2Permute(state);
  }
}

/** 원소 4개짜리 해시 (그룹 주문의 주문별 해시에 쓰인다) */
export const poseidon2HashNoPad = (input: readonly bigint[]): bigint[] =>
  poseidon2HashNToM(input, 4);

export const poseidon2HashTwoToOne = (
  a: readonly bigint[],
  b: readonly bigint[],
): bigint[] => poseidon2HashNoPad([...a, ...b]);

/** 트랜잭션 해시·서명 챌린지에 쓰는 F_{p^5} 출력 해시 */
export const poseidon2HashToFp5 = (input: readonly bigint[]): Fp5 =>
  poseidon2HashNToM(input, 5) as unknown as Fp5;

// ─── ECgFp5 스칼라체 ──────────────────────────────────────────────────

/** 군의 위수 n (소수, 약 2^319) */
export const EC_ORDER =
  1067993516717146951041484916571792702745057740581727230159139685185762082554198619328292418486241n;

export const scalarMod = (a: bigint): bigint => {
  const r = a % EC_ORDER;
  return r < 0n ? r + EC_ORDER : r;
};

export function scalarToBytes(s: bigint): Buffer {
  if (s < 0n || s >= 1n << 320n) {
    throw new Error('❌ scalar out of range for 40-byte encoding');
  }
  const out = Buffer.alloc(40);
  let v = s;
  for (let i = 0; i < 5; i++) {
    out.writeBigUInt64LE(v & 0xffffffffffffffffn, i * 8);
    v >>= 64n;
  }
  return out;
}

const leBytesToBigInt = (bytes: Uint8Array): bigint => {
  let v = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(bytes[i]);
  return v;
};

/** 40바이트 리틀엔디언 → 스칼라. n 이상이면 mod n 으로 줄인다 (레퍼런스와 동일) */
export function scalarFromBytes(bytes: Uint8Array): bigint {
  if (bytes.length !== 40) {
    throw new Error(`❌ scalar expects 40 bytes, got ${bytes.length}`);
  }
  return scalarMod(leBytesToBigInt(bytes));
}

// F_{p^5} 원소(해시 출력)를 320비트 정수로 보고 mod n
export const scalarFromFp5 = (e: Fp5): bigint =>
  scalarMod(
    e[0] | (e[1] << 64n) | (e[2] << 128n) | (e[3] << 192n) | (e[4] << 256n),
  );

/** [1, n) 균등 난수 스칼라 — API 키 생성용 (기각 표본추출이라 편향 없음) */
export function randomScalar(): bigint {
  for (;;) {
    const bytes = crypto.randomBytes(40);
    bytes[39] &= 0x7f; // 319비트로 자른다 (n < 2^319)
    const v = leBytesToBigInt(bytes);
    if (v !== 0n && v < EC_ORDER) return v;
  }
}

// ─── ECgFp5 곡선 ──────────────────────────────────────────────────────

/**
 * 분수 좌표 (x, u) = (X/Z, U/T), u = x/y. 중립원 N 은 u = 0.
 * 덧셈 공식은 완전(complete)하다 — 같은 점·중립원 등 특수 경우 분기가 없다.
 */
export interface EcPoint {
  x: Fp5;
  z: Fp5;
  u: Fp5;
  t: Fp5;
}

// 곡선 y^2 = x(x^2 + a·x + b), a = 2, b = 263·X
const EC_A: Fp5 = [2n, 0n, 0n, 0n, 0n];
const EC_B1 = 263n;
const EC_B_MUL4: Fp5 = [0n, 4n * EC_B1, 0n, 0n, 0n];

export const EC_NEUTRAL: EcPoint = {
  x: FP5_ZERO,
  z: FP5_ONE,
  u: FP5_ZERO,
  t: FP5_ONE,
};

export const EC_GENERATOR: EcPoint = {
  x: [
    12883135586176881569n,
    4356519642755055268n,
    5248930565894896907n,
    2165973894480315022n,
    2448410071095648785n,
  ],
  z: FP5_ONE,
  u: FP5_ONE,
  t: [4n, 0n, 0n, 0n, 0n],
};

export const ecIsNeutral = (p: EcPoint): boolean => fp5IsZero(p.u);

// 같은 군 원소인지 (u1/t1 == u2/t2)
export const ecEquals = (p: EcPoint, q: EcPoint): boolean =>
  fp5Equals(fp5Mul(p.u, q.t), fp5Mul(q.u, p.t));

export function ecAdd(p: EcPoint, q: EcPoint): EcPoint {
  const t1 = fp5Mul(p.x, q.x);
  const t2 = fp5Mul(p.z, q.z);
  const t3 = fp5Mul(p.u, q.u);
  const t4 = fp5Mul(p.t, q.t);
  const t5 = fp5Sub(fp5Mul(fp5Add(p.x, p.z), fp5Add(q.x, q.z)), fp5Add(t1, t2));
  const t6 = fp5Sub(fp5Mul(fp5Add(p.u, p.t), fp5Add(q.u, q.t)), fp5Add(t3, t4));
  const t2b = fp5MulKX(t2, EC_B1);
  const t7 = fp5Add(t1, t2b);
  const t8 = fp5Mul(t4, t7);
  const t9 = fp5Mul(t3, fp5Add(fp5MulKX(t5, 2n * EC_B1), fp5Double(t7)));
  const t10 = fp5Mul(fp5Add(t4, fp5Double(t3)), fp5Add(t5, t7));
  return {
    x: fp5MulKX(fp5Sub(t10, t8), EC_B1),
    z: fp5Sub(t8, t9),
    u: fp5Mul(t6, fp5Sub(t2b, t1)),
    t: fp5Add(t8, t9),
  };
}

export function ecDouble(p: EcPoint): EcPoint {
  const t1 = fp5Mul(p.z, p.t);
  const t2 = fp5Mul(t1, p.t);
  const x1 = fp5Square(t2);
  const z1 = fp5Mul(t1, p.u);
  const t3 = fp5Square(p.u);
  const w1 = fp5Sub(t2, fp5Mul(t3, fp5Double(fp5Add(p.x, p.z))));
  const t4 = fp5Square(z1);
  const zNew = fp5Square(w1);
  return {
    x: fp5MulKX(t4, 4n * EC_B1),
    z: zNew,
    u: fp5Sub(fp5Square(fp5Add(w1, z1)), fp5Add(t4, zNew)),
    t: fp5Sub(fp5Double(x1), fp5Add(fp5Scale(t4, 4n), zNew)),
  };
}

/** 군 원소 → F_{p^5} 정규 인코딩 w = t/u (중립원은 0) */
export const ecEncode = (p: EcPoint): Fp5 => fp5Mul(p.t, fp5InvOrZero(p.u));

/** 정규 인코딩 복원. 유효하지 않은 인코딩이면 null */
export function ecDecode(w: Fp5): EcPoint | null {
  // w = y/x 이므로 x^2 − (w^2 − a)·x + b = 0 을 풀고, 두 해 중 제곱잉여가 아닌 쪽을 택한다
  const e = fp5Sub(fp5Square(w), EC_A);
  const delta = fp5Sub(fp5Square(e), EC_B_MUL4);
  const r = fp5CanonicalSqrt(delta);
  if (r === null) {
    // 판별식이 제곱잉여가 아니면 w = 0(중립원)만 유효
    return fp5IsZero(w) ? { ...EC_NEUTRAL } : null;
  }
  const half = (GL_P + 1n) >> 1n; // 2 의 역원
  const x1 = fp5Scale(fp5Add(e, r), half);
  const x2 = fp5Scale(fp5Sub(e, r), half);
  const x = fp5Legendre(x1) === 1n ? x2 : x1;
  return { x, z: FP5_ONE, u: FP5_ONE, t: w };
}

const WINDOW_BITS = 4;
const WINDOW_SIZE = 1 << WINDOW_BITS; // 16
const SCALAR_WINDOWS = 80; // 320비트 / 4

// d·P (d = 1..15)
function ecMultiples(p: EcPoint): EcPoint[] {
  const out: EcPoint[] = [p];
  for (let d = 2; d < WINDOW_SIZE; d++) {
    out.push(d % 2 === 0 ? ecDouble(out[d / 2 - 1]) : ecAdd(out[d - 2], p));
  }
  return out;
}

/** 임의 점의 스칼라 곱 (4비트 고정 윈도우). 서명 검증에서만 쓴다 */
export function ecMul(p: EcPoint, scalar: bigint): EcPoint {
  const k = scalarMod(scalar);
  const table = ecMultiples(p);
  let acc: EcPoint = EC_NEUTRAL;
  for (let j = SCALAR_WINDOWS - 1; j >= 0; j--) {
    for (let i = 0; i < WINDOW_BITS; i++) acc = ecDouble(acc);
    const d = Number((k >> BigInt(j * WINDOW_BITS)) & 0xfn);
    if (d !== 0) acc = ecAdd(acc, table[d - 1]);
  }
  return acc;
}

// 생성원 고정 기저 테이블: G_TABLE[j][d-1] = d · 16^j · G. 처음 쓸 때 한 번만 만든다
let G_TABLE: EcPoint[][] | undefined;

function generatorTable(): EcPoint[][] {
  if (G_TABLE) return G_TABLE;
  const table: EcPoint[][] = [];
  let base = EC_GENERATOR;
  for (let j = 0; j < SCALAR_WINDOWS; j++) {
    const row = ecMultiples(base);
    table.push(row);
    base = ecDouble(row[WINDOW_SIZE / 2 - 1]); // 8·base → 16·base
  }
  G_TABLE = table;
  return table;
}

/** k·G — 테이블 덧셈 80회 (더블링 없음). 서명·공개키 계산의 주 경로 */
export function ecMulGenerator(scalar: bigint): EcPoint {
  const k = scalarMod(scalar);
  const table = generatorTable();
  let acc: EcPoint = EC_NEUTRAL;
  for (let j = 0; j < SCALAR_WINDOWS; j++) {
    const d = Number((k >> BigInt(j * WINDOW_BITS)) & 0xfn);
    if (d !== 0) acc = ecAdd(acc, table[j][d - 1]);
  }
  return acc;
}

// ─── Schnorr 서명 ─────────────────────────────────────────────────────

export interface SchnorrSignature {
  s: bigint;
  e: bigint;
}

/** 공개키 = sk·G 의 정규 인코딩 (F_{p^5} 원소 하나, 40바이트) */
export const schnorrPublicKey = (sk: bigint): Fp5 =>
  ecEncode(ecMulGenerator(sk));

/**
 * 서명용 난수 k 를 뽑는다 (hedged nonce).
 * OS 난수 64바이트에 비밀키와 메시지를 섞어 SHA-512 로 뽑으므로, 난수원이 약해져도
 * (가상머신 스냅샷 복제 등) 같은 k 가 다른 메시지에 재사용되지 않는다.
 * k 가 한 번이라도 재사용·노출되면 비밀키가 그대로 복원된다.
 */
function deriveNonce(sk: bigint, msg: Fp5): bigint {
  for (;;) {
    const digest = crypto
      .createHash('sha512')
      .update('lighter-schnorr-nonce-v1')
      .update(crypto.randomBytes(64))
      .update(scalarToBytes(sk))
      .update(fp5ToBytes(msg))
      .digest();
    // 512비트를 n 으로 줄인다 — 편향 2^-193 수준으로 무시 가능
    const k = scalarMod(leBytesToBigInt(digest));
    if (k !== 0n) return k;
  }
}

/**
 * 해시된 메시지(F_{p^5})에 서명한다.
 * @param k 테스트 전용 — 고정 벡터 대조에만 넘긴다. 운영 경로에서는 절대 지정하지 말 것
 */
export function schnorrSign(
  msg: Fp5,
  sk: bigint,
  k?: bigint,
): SchnorrSignature {
  if (sk <= 0n || sk >= EC_ORDER) {
    throw new Error('❌ Lighter private key scalar is out of range');
  }
  const nonce = k ?? deriveNonce(sk, msg);
  if (nonce <= 0n || nonce >= EC_ORDER) {
    throw new Error('❌ Schnorr nonce is out of range');
  }
  const r = ecEncode(ecMulGenerator(nonce));
  const e = scalarFromFp5(poseidon2HashToFp5([...r, ...msg]));
  const s = scalarMod(nonce - e * sk);
  return { s, e };
}

/** 서명 검증: r = s·G + e·pk 를 복원해 e == H(r ‖ H(m)) 인지 본다 */
export function schnorrVerify(
  publicKey: Fp5,
  msg: Fp5,
  sig: SchnorrSignature,
): boolean {
  if (sig.s < 0n || sig.s >= EC_ORDER || sig.e < 0n || sig.e >= EC_ORDER) {
    return false;
  }
  const pk = ecDecode(publicKey);
  if (!pk) return false;
  const r = ecAdd(ecMulGenerator(sig.s), ecMul(pk, sig.e));
  if (ecIsNeutral(r)) return false;
  const e = scalarFromFp5(poseidon2HashToFp5([...ecEncode(r), ...msg]));
  return e === sig.e;
}

export const signatureToBytes = (sig: SchnorrSignature): Buffer =>
  Buffer.concat([scalarToBytes(sig.s), scalarToBytes(sig.e)]);

export function signatureFromBytes(bytes: Uint8Array): SchnorrSignature {
  if (bytes.length !== 80) {
    throw new Error(`❌ signature expects 80 bytes, got ${bytes.length}`);
  }
  return {
    s: leBytesToBigInt(bytes.subarray(0, 40)),
    e: leBytesToBigInt(bytes.subarray(40, 80)),
  };
}

// ─── 자가 검증 (Known Answer Test) ────────────────────────────────────

const limbsToScalar = (l: readonly bigint[]): bigint =>
  l[0] | (l[1] << 64n) | (l[2] << 128n) | (l[3] << 192n) | (l[4] << 256n);

// 레퍼런스 리포 signature/schnorr/schnorr_test.go 의 고정 벡터 (sk, H(m), k → s, e)
const KAT = {
  sk: [
    12235002942052073545n,
    1175977464658719998n,
    8536934969147463310n,
    6524687619313720391n,
    2922072024880609112n,
  ],
  msg: [
    8398652514106806347n,
    11069112711939986896n,
    9732488227085561369n,
    18076754337204438535n,
    17155407358725346236n,
  ],
  k: [
    5245666847777449560n,
    15178169970799106939n,
    4403065012435293749n,
    15306540389399388999n,
    8935555081913173844n,
  ],
  s: [
    6950590877883398434n,
    17178336263794770543n,
    11012823478139181320n,
    16445091359523510936n,
    5882925226143600273n,
  ],
  e: [
    4544744459434870309n,
    4180764085957612004n,
    3024669018778978615n,
    15433417688859446606n,
    6775027260348937828n,
  ],
};

let katPassed = false;

/**
 * 서명 경로 전체(고정 기저 곱 → 인코딩 → Poseidon2 → 스칼라 연산 → 검증)를 고정 벡터로 한 번 확인한다.
 * 빌드·런타임 문제로 연산이 어긋난 상태에서 실거래 서명을 내보내지 않기 위한 장치 —
 * 어긋나면 던져서 서명 자체를 막는다. 프로세스당 1회만 실제로 계산한다.
 */
export function assertCryptoSelfTest(): void {
  if (katPassed) return;
  const sk = limbsToScalar(KAT.sk);
  const msg = KAT.msg as unknown as Fp5;
  const sig = schnorrSign(msg, sk, limbsToScalar(KAT.k));
  if (sig.s !== limbsToScalar(KAT.s) || sig.e !== limbsToScalar(KAT.e)) {
    throw new Error(
      '❌ Lighter crypto self-test failed: signature does not match the known-answer vector',
    );
  }
  if (!schnorrVerify(schnorrPublicKey(sk), msg, sig)) {
    throw new Error(
      '❌ Lighter crypto self-test failed: known-answer signature did not verify',
    );
  }
  katPassed = true;
}
