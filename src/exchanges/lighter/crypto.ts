// Pure-TS port of elliottech/poseidon_crypto.
// Do not edit the arithmetic: it is pinned by the poseidon_crypto vectors in __tests__/crypto.test.ts.

import crypto from 'crypto';

/**
 * Cryptographic primitives for Lighter (zkLighter) signing, in pure TypeScript (BigInt).
 *
 * Lighter signs transactions with its own scheme, not EIP-712. The official signer is written in Go
 * and shipped as a native library / WASM; this is a straight port of the official implementation
 * (github.com/elliottech/poseidon_crypto) that runs without native or WASM assets.
 *
 *   - Goldilocks prime field F_p (p = 2^64 − 2^32 + 1)
 *   - Quintic extension field F_{p^5} = F_p[X] / (X^5 − 3)
 *   - ECgFp5 curve — a prime-order group (no cofactor); an element's canonical encoding is one F_{p^5} value
 *   - Poseidon2 hash (width 12, rate 8, S-box x^7, 8 full + 22 partial rounds)
 *   - Schnorr signature: r = k·G, e = H(r ‖ H(m)), s = k − e·sk (mod n). Signature = s(40B LE) ‖ e(40B LE)
 *
 * How it is verified (run again after any change):
 *   - compared with the fixed vectors (Poseidon2, curve, Schnorr) of the official implementation
 *     (github.com/elliottech/poseidon_crypto)
 *
 * ⚠ BigInt arithmetic is not constant-time. It assumes a signer that runs locally with its own key;
 *   do not use it in a service where others' input lets them time the signing remotely.
 */

// ─── Goldilocks prime field ───────────────────────────────────────────

export const GL_P = 0xffffffff00000001n;

// Every element is kept in canonical form [0, p); the operations below assume canonical inputs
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

// The inverse of 0 is defined as 0 (same as InverseOrZero in the official implementation)
export const glInvOrZero = (a: bigint): bigint =>
  a === 0n ? 0n : glPow(a, GL_P - 2n);

const GL_TWO_ADICITY = 32n;
const GL_POWER_OF_TWO_GENERATOR = 7277203076849721926n;

/** Square root (Tonelli–Shanks). null for a quadratic non-residue */
export function glSqrt(a: bigint): bigint | null {
  if (a === 0n) return 0n;
  // Euler's criterion: a^((p-1)/2) must be 1 for a quadratic residue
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

// ─── Quintic extension field F_{p^5} ──────────────────────────────────

export type Fp5 = readonly [bigint, bigint, bigint, bigint, bigint];

export const FP5_ZERO: Fp5 = [0n, 0n, 0n, 0n, 0n];
export const FP5_ONE: Fp5 = [1n, 0n, 0n, 0n, 0n];

// X^5 = 3; fifth root of unity for the Frobenius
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

// Adds up all products per coefficient, then reduces once (BigInt, so no intermediate overflow)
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

// Multiplication by a base-field scalar
export const fp5Scale = (a: Fp5, k: bigint): Fp5 => [
  (a[0] * k) % GL_P,
  (a[1] * k) % GL_P,
  (a[2] * k) % GL_P,
  (a[3] * k) % GL_P,
  (a[4] * k) % GL_P,
];

// Multiplies by (k·X): a shortcut for the curve constant B = 263·X and its multiples.
// Since X^5 = 3, the coefficients shift by one place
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

// Only the constant term of a · f (for the norm)
const fp5MulConstTerm = (a: Fp5, f: Fp5): bigint =>
  (a[0] * f[0] + 3n * (a[1] * f[4] + a[2] * f[3] + a[3] * f[2] + a[4] * f[1])) %
  GL_P;

/** Inverse (0 for 0): a^(p^4+p^3+p^2+p) through the Frobenius, times the inverse of the norm */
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

/** Square root, or null if there is none (the sign is not normalized — see fp5CanonicalSqrt) */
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

// Sgn0 as the official implementation computes it: in effect, true when the first coefficient is even (0 included)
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

/** Legendre symbol: 1 for a quadratic residue, p−1 for a non-residue, 0 for 0 */
export function fp5Legendre(x: Fp5): bigint {
  const frob1 = fp5Frobenius(x);
  const frob2 = fp5Frobenius(frob1);
  const frob1x2 = fp5Mul(frob1, frob2);
  const frob2of = fp5Frobenius2(frob1x2);
  // x^(1+p+p^2+p^3+p^4) is in the base field — only the constant term is needed
  const xr = fp5MulConstTerm(fp5Mul(x, frob1x2), frob2of);
  return glPow(xr, (GL_P - 1n) >> 1n);
}

export function fp5ToBytes(e: Fp5): Buffer {
  const out = Buffer.alloc(40);
  for (let i = 0; i < 5; i++) out.writeBigUInt64LE(e[i], i * 8);
  return out;
}

/** 40 bytes little-endian → F_{p^5}. Rejects any limb that is not canonical (< p) */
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

// ─── Poseidon2 (Goldilocks, width 12) ─────────────────────────────────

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

// Multiplies each group of 4 elements by circ(2,3,1,1), then adds the sum of the elements in the same
// position (mod 4). Adds rc as well when it is given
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

/** Poseidon2 permutation (in place). The input has length 12 */
export function poseidon2Permute(s: bigint[]): void {
  if (s.length !== P2_WIDTH) {
    throw new Error(`❌ Poseidon2 state must have ${P2_WIDTH} elements`);
  }
  for (let i = 0; i < P2_WIDTH; i++) s[i] %= GL_P;

  // First 4 full rounds: (linear layer) → [+RC, S-box, linear layer] × 4
  p2ExternalLinear(s, P2_EXTERNAL_CONSTANTS[0]);
  for (let r = 1; r <= P2_ROUNDS_F_HALF; r++) {
    for (let i = 0; i < P2_WIDTH; i++) s[i] = p2Sbox(s[i]);
    p2ExternalLinear(
      s,
      r < P2_ROUNDS_F_HALF ? P2_EXTERNAL_CONSTANTS[r] : undefined,
    );
  }

  // 22 partial rounds: +RC and S-box on s[0] only, then the internal linear layer (diagonal + sum of all)
  for (let r = 0; r < P2_ROUNDS_P; r++) {
    s[0] = p2Sbox((s[0] + P2_INTERNAL_CONSTANTS[r]) % GL_P);
    let sum = 0n;
    for (let i = 0; i < P2_WIDTH; i++) sum += s[i];
    for (let i = 0; i < P2_WIDTH; i++) {
      s[i] = (s[i] * P2_MATRIX_DIAG[i] + sum) % GL_P;
    }
  }

  // Last 4 full rounds: [+RC, S-box, linear layer] × 4
  for (let r = P2_ROUNDS_F_HALF; r < 2 * P2_ROUNDS_F_HALF; r++) {
    const rc = P2_EXTERNAL_CONSTANTS[r];
    for (let i = 0; i < P2_WIDTH; i++) s[i] = p2Sbox((s[i] + rc[i]) % GL_P);
    p2ExternalLinear(s);
  }
}

/**
 * Sponge hash (no padding; the plonky2 way, which **overwrites** the rate cells).
 * If the last block is shorter than the rate, the other cells keep the previous permutation's output.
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

/** Hash with a 4-element output (used for the hash of each order in a grouped order) */
export const poseidon2HashNoPad = (input: readonly bigint[]): bigint[] =>
  poseidon2HashNToM(input, 4);

export const poseidon2HashTwoToOne = (
  a: readonly bigint[],
  b: readonly bigint[],
): bigint[] => poseidon2HashNoPad([...a, ...b]);

/** Hash with an F_{p^5} output, for transaction hashes and the signature challenge */
export const poseidon2HashToFp5 = (input: readonly bigint[]): Fp5 =>
  poseidon2HashNToM(input, 5) as unknown as Fp5;

// ─── ECgFp5 scalar field ──────────────────────────────────────────────

/** Group order n (prime, about 2^319) */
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

/** 40 bytes little-endian → scalar, reduced mod n when ≥ n (as in the official implementation) */
export function scalarFromBytes(bytes: Uint8Array): bigint {
  if (bytes.length !== 40) {
    throw new Error(`❌ scalar expects 40 bytes, got ${bytes.length}`);
  }
  return scalarMod(leBytesToBigInt(bytes));
}

// Reads an F_{p^5} element (a hash output) as a 320-bit integer, mod n
export const scalarFromFp5 = (e: Fp5): bigint =>
  scalarMod(
    e[0] | (e[1] << 64n) | (e[2] << 128n) | (e[3] << 192n) | (e[4] << 256n),
  );

/** Uniformly random scalar in [1, n), for API key generation (rejection sampling, so no bias) */
export function randomScalar(): bigint {
  for (;;) {
    const bytes = crypto.randomBytes(40);
    bytes[39] &= 0x7f; // cut to 319 bits (n < 2^319)
    const v = leBytesToBigInt(bytes);
    if (v !== 0n && v < EC_ORDER) return v;
  }
}

// ─── ECgFp5 curve ─────────────────────────────────────────────────────

/**
 * Fractional coordinates (x, u) = (X/Z, U/T), u = x/y. The neutral element N has u = 0.
 * The addition formulas are complete — no branch for special cases (equal points, the neutral element, …).
 */
export interface EcPoint {
  x: Fp5;
  z: Fp5;
  u: Fp5;
  t: Fp5;
}

// Curve y^2 = x(x^2 + a·x + b), a = 2, b = 263·X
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

// Whether two points are the same group element (u1/t1 == u2/t2)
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

/** Group element → canonical encoding in F_{p^5}, w = t/u (0 for the neutral element) */
export const ecEncode = (p: EcPoint): Fp5 => fp5Mul(p.t, fp5InvOrZero(p.u));

/** Decodes a canonical encoding. null for an invalid encoding */
export function ecDecode(w: Fp5): EcPoint | null {
  // Since w = y/x, solve x^2 − (w^2 − a)·x + b = 0 and take the root that is not a quadratic residue
  const e = fp5Sub(fp5Square(w), EC_A);
  const delta = fp5Sub(fp5Square(e), EC_B_MUL4);
  const r = fp5CanonicalSqrt(delta);
  if (r === null) {
    // When the discriminant is not a quadratic residue, only w = 0 (the neutral element) is valid
    return fp5IsZero(w) ? { ...EC_NEUTRAL } : null;
  }
  const half = (GL_P + 1n) >> 1n; // inverse of 2
  const x1 = fp5Scale(fp5Add(e, r), half);
  const x2 = fp5Scale(fp5Sub(e, r), half);
  const x = fp5Legendre(x1) === 1n ? x2 : x1;
  return { x, z: FP5_ONE, u: FP5_ONE, t: w };
}

const WINDOW_BITS = 4;
const WINDOW_SIZE = 1 << WINDOW_BITS; // 16
const SCALAR_WINDOWS = 80; // 320 bits / 4

// d·P (d = 1..15)
function ecMultiples(p: EcPoint): EcPoint[] {
  const out: EcPoint[] = [p];
  for (let d = 2; d < WINDOW_SIZE; d++) {
    out.push(d % 2 === 0 ? ecDouble(out[d / 2 - 1]) : ecAdd(out[d - 2], p));
  }
  return out;
}

/** Scalar multiplication of any point (fixed 4-bit window). Used only to verify signatures */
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

// Fixed-base table of the generator: G_TABLE[j][d-1] = d · 16^j · G. Built once, on first use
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

/** k·G — 80 table additions (no doublings). The main path for signatures and public keys */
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

// ─── Schnorr signatures ───────────────────────────────────────────────

export interface SchnorrSignature {
  s: bigint;
  e: bigint;
}

/** Public key = canonical encoding of sk·G (one F_{p^5} element, 40 bytes) */
export const schnorrPublicKey = (sk: bigint): Fp5 =>
  ecEncode(ecMulGenerator(sk));

/**
 * Draws the signing nonce k (hedged nonce).
 * It is SHA-512 over 64 bytes of OS randomness, the private key and the message, so a weakened random
 * source (a cloned virtual machine snapshot, for example) does not reuse one k for different messages.
 * A k that is ever reused or exposed gives away the private key.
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
    // Reduces 512 bits mod n — a bias of about 2^-193, negligible
    const k = scalarMod(leBytesToBigInt(digest));
    if (k !== 0n) return k;
  }
}

/**
 * Signs a hashed message (F_{p^5}).
 * @param k for tests only — passed only to check fixed vectors. Never set it in production code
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

/** Verifies a signature: recovers r = s·G + e·pk and checks that e == H(r ‖ H(m)) */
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

// ─── Self-test (Known Answer Test) ────────────────────────────────────

const limbsToScalar = (l: readonly bigint[]): bigint =>
  l[0] | (l[1] << 64n) | (l[2] << 128n) | (l[3] << 192n) | (l[4] << 256n);

// Fixed vector from signature/schnorr/schnorr_test.go of the official implementation (sk, H(m), k → s, e)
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
 * Checks the whole signing path (fixed-base multiplication → encoding → Poseidon2 → scalar arithmetic
 * → verification) once against a fixed vector, so that no real trade is signed while a build or
 * runtime problem has broken the arithmetic: a mismatch throws and so blocks signing. Only the first
 * call per process computes it.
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
