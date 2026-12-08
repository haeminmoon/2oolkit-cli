// Reference vectors from elliottech/poseidon_crypto (Poseidon2, ECgFp5, Schnorr).
import { describe, expect, it } from 'vitest';
import * as c from '../crypto';

const limbs = (l: bigint[]): bigint =>
  l[0] | (l[1] << 64n) | (l[2] << 128n) | (l[3] << 192n) | (l[4] << 256n);

describe('lighter.crypto — reference vectors', () => {
  it('Poseidon2 permutation', () => {
    const state = [
      5417613058500526590n,
      2481548824842427254n,
      6473243198879784792n,
      1720313757066167274n,
      2806320291675974571n,
      7407976414706455446n,
      1105257841424046885n,
      7613435757403328049n,
      3376066686066811538n,
      5888575799323675710n,
      6689309723188675948n,
      2468250420241012720n,
    ];
    c.poseidon2Permute(state);
    expect(state).toEqual([
      5364184781011389007n,
      15309475861242939136n,
      5983386513087443499n,
      886942118604446276n,
      14903657885227062600n,
      7742650891575941298n,
      1962182278500985790n,
      10213480816595178755n,
      3510799061817443836n,
      4610029967627506430n,
      7566382334276534836n,
      2288460879362380348n,
    ]);
  });

  it('sponge hash: multi-block, non-canonical input, two-to-one, Fp5 output', () => {
    expect(
      c.poseidon2HashNToM(
        [
          2963773914414780088n,
          8389525300242074234n,
          3700959901615818008n,
          6116199383751757212n,
          3418607418699599889n,
          8793277256263635044n,
          448623437464918480n,
          1857310021116627925n,
          6145634616307237342n,
          1548353948794474539n,
          2318110128254703527n,
          8347759953730634762n,
        ],
        12,
      ),
    ).toEqual([
      3627923032009111551n,
      1460752551327577353n,
      1084214837491058067n,
      1841622875286057462n,
      3996252440506437984n,
      1276718204392552803n,
      8564515621134952155n,
      9252927025993202701n,
      1147435538714642916n,
      16407277821156164797n,
      11997661877740155273n,
      12485021000320141292n,
    ]);
    // Inputs at or above the field order must be reduced to the same values
    const P = c.GL_P;
    expect(
      c.poseidon2HashNoPad([
        P + 1n,
        P + 2n,
        P + 3n,
        (1n << 64n) - 1n,
        (1n << 64n) - 2n,
      ]),
    ).toEqual([
      14216040864787980138n,
      17275303675000904868n,
      11831395338463193314n,
      281267649235863375n,
    ]);
    expect(
      c.poseidon2HashTwoToOne(
        [
          3777312593917610528n,
          6858608920877200812n,
          5269611035257552853n,
          10607733449481270434n,
        ],
        [
          10355703322562521155n,
          1039917189921776884n,
          10844249567941924238n,
          14291130953945924124n,
        ],
      ),
    ).toEqual([
      1453933811752520343n,
      16186418140372484281n,
      9207215809524681813n,
      10182182911172027974n,
    ]);
    expect([
      ...c.poseidon2HashToFp5([
        3451004116618606032n,
        11263134342958518251n,
        10957204882857370932n,
        5369763041201481933n,
        7695734348563036858n,
        1393419330378128434n,
        7387917082382606332n,
      ]),
    ]).toEqual([
      17992684813643984528n,
      5243896189906434327n,
      7705560276311184368n,
      2785244775876017560n,
      14449776097783372302n,
    ]);
  });

  it('curve: encode and scalar multiplication', () => {
    const point: c.EcPoint = {
      x: [
        8219099146870311261n,
        1751466925979295147n,
        7427996218561204331n,
        5499363376829590386n,
        17146362437196146248n,
      ],
      z: [
        9697849239028047855n,
        5846309906783017685n,
        10545493423738651463n,
        2054382452661947581n,
        7470471124463677860n,
      ],
      u: [
        2901139745109740356n,
        15850005224840060392n,
        3464972059371886732n,
        15264046134718393739n,
        9208307769190416697n,
      ],
      t: [
        4691886900801030369n,
        14793814721360336872n,
        14452533794393275351n,
        3652664841353278369n,
        4894903405053011144n,
      ],
    };
    expect([...c.ecEncode(point)]).toEqual([
      11698180777452980608n,
      17225201015770513568n,
      2048901991804183462n,
      12372738397545947475n,
      13773458998102781339n,
    ]);

    const p1: c.EcPoint = {
      x: [
        16818074783491816710n,
        5830279414330569119n,
        3449083115922675783n,
        1268145320872323641n,
        12614816166275380125n,
      ],
      z: c.FP5_ONE,
      u: c.FP5_ONE,
      t: [
        7534507442095725921n,
        16658460051907528927n,
        12417574136563175256n,
        2750788641759288856n,
        620002843272906439n,
      ],
    };
    const expected: c.EcPoint = {
      x: [
        16885333682092300432n,
        5595343485914691669n,
        13188593663496831978n,
        10414629856394645794n,
        5668658507670629815n,
      ],
      z: c.FP5_ONE,
      u: c.FP5_ONE,
      t: [
        9486104512504676657n,
        14312981644741144668n,
        5159846406177847664n,
        15978863787033795628n,
        3249948839313771192n,
      ],
    };
    const k = limbs([
      996458928865875995n,
      7368213710557165165n,
      8553572641065079816n,
      15282443801767955752n,
      251150557732720826n,
    ]);
    expect(c.ecEquals(c.ecMul(p1, k), expected)).toBe(true);
  });

  it('group laws: fixed-base table == generic multiplication, order, encode/decode', () => {
    const k = c.randomScalar();
    const viaTable = c.ecMulGenerator(k);
    expect(c.ecEquals(viaTable, c.ecMul(c.EC_GENERATOR, k))).toBe(true);
    // n·G = neutral element
    const nMinus1 = c.ecMul(c.EC_GENERATOR, c.EC_ORDER - 1n);
    expect(c.ecIsNeutral(nMinus1)).toBe(false);
    expect(c.ecIsNeutral(c.ecAdd(nMinus1, c.EC_GENERATOR))).toBe(true);
    // Doubling == adding a point to itself (complete formulas)
    expect(c.ecEquals(c.ecDouble(viaTable), c.ecAdd(viaTable, viaTable))).toBe(
      true,
    );
    const decoded = c.ecDecode(c.ecEncode(viaTable));
    expect(decoded && c.ecEquals(decoded, viaTable)).toBe(true);
    // 0 decodes only to the neutral element, and values that are not on the curve are rejected
    expect(c.ecIsNeutral(c.ecDecode(c.FP5_ZERO) as c.EcPoint)).toBe(true);
    let rejected = 0;
    for (let i = 1n; i <= 40n; i++) {
      if (c.ecDecode([i, 0n, 0n, 0n, 0n]) === null) rejected++;
    }
    expect(rejected).toBeGreaterThan(5);
  });

  it('Fp5 field: inverse, square root, bytes round trip', () => {
    const a = c.poseidon2HashToFp5([7n, 8n, 9n]);
    expect([...c.fp5Mul(a, c.fp5InvOrZero(a))]).toEqual([...c.FP5_ONE]);
    expect([...c.fp5Square(a)]).toEqual([...c.fp5Mul(a, a)]);
    const root = c.fp5CanonicalSqrt(c.fp5Square(a));
    expect(root).not.toBeNull();
    expect([...c.fp5Square(root as c.Fp5)]).toEqual([...c.fp5Square(a)]);
    expect([...c.fp5FromBytes(c.fp5ToBytes(a))]).toEqual([...a]);
    // A non-canonical limb is rejected
    const bad = Buffer.alloc(40, 0xff);
    expect(() => c.fp5FromBytes(bad)).toThrow(/not canonical/);
    expect(() => c.fp5FromBytes(Buffer.alloc(39))).toThrow(/40 bytes/);
  });

  // signature/schnorr/schnorr_test.go — (sk, H(m), k) → (s, e)
  const SCHNORR_VECTORS = [
    {
      sk: [
        12235002942052073545n,
        1175977464658719998n,
        8536934969147463310n,
        6524687619313720391n,
        2922072024880609112n,
      ],
      m: [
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
    },
    {
      sk: [
        14609471659974493146n,
        15558617123161593410n,
        853367204868339037n,
        17594253198278631904n,
        368396584122947478n,
      ],
      m: [
        14569490467507212064n,
        2707063505563578676n,
        7506743487465742335n,
        12569771346154554175n,
        4305083698940175790n,
      ],
      k: [
        1980123857560067020n,
        10696795398834097509n,
        3211831869376171671n,
        6194822139276031840n,
        3482023782412490864n,
      ],
      s: [
        15189311883262425203n,
        16924634885527914505n,
        11098200095411565797n,
        11441434601417451505n,
        2245797172600273048n,
      ],
      e: [
        4905460437060282008n,
        9275377852059362729n,
        10383772785796962929n,
        6858067464918579610n,
        7078247668913970626n,
      ],
    },
    {
      sk: [
        846395111423676945n,
        1354180063821346280n,
        5751371120309175011n,
        4898038106472090654n,
        1076345918732914302n,
      ],
      m: [
        17529153479246803593n,
        1743712677205511695n,
        4834285972617397460n,
        5486672566342530358n,
        7254989001695704129n,
      ],
      k: [
        10299597990997564957n,
        8547298489021408803n,
        12250978550108858722n,
        5282281975236198197n,
        5328603554431393061n,
      ],
      s: [
        1747989245728027396n,
        18083435619737379521n,
        18276259610811995786n,
        15101757397705334408n,
        5007814817019340642n,
      ],
      e: [
        4911725746357568132n,
        12205663641120664338n,
        16433506899074513700n,
        14763562571101437023n,
        2547950465160283358n,
      ],
    },
  ];

  it.each(SCHNORR_VECTORS.map((v, i) => [i, v] as const))(
    'Schnorr signature vector #%i',
    (_i, v) => {
      const msg = v.m as unknown as c.Fp5;
      const sk = limbs(v.sk);
      const sig = c.schnorrSign(msg, sk, limbs(v.k));
      expect(sig.s).toBe(limbs(v.s));
      expect(sig.e).toBe(limbs(v.e));
      const pk = c.schnorrPublicKey(sk);
      expect(c.schnorrVerify(pk, msg, sig)).toBe(true);
      // Fails if the signature, the message or the key differs
      expect(c.schnorrVerify(pk, msg, { s: sig.s, e: sig.e ^ 1n })).toBe(false);
      expect(c.schnorrVerify(pk, msg, { s: sig.s ^ 1n, e: sig.e })).toBe(false);
      const otherMsg = c.poseidon2HashToFp5([1n]);
      expect(c.schnorrVerify(pk, otherMsg, sig)).toBe(false);
      expect(c.schnorrVerify(c.schnorrPublicKey(sk + 1n), msg, sig)).toBe(
        false,
      );
      // Non-canonical signature values (n or more) are rejected — against signature malleability
      expect(
        c.schnorrVerify(pk, msg, { s: sig.s + c.EC_ORDER, e: sig.e }),
      ).toBe(false);
    },
  );

  it('signing uses a fresh nonce every time and never accepts a bad one', () => {
    const sk = c.randomScalar();
    const msg = c.poseidon2HashToFp5([42n]);
    const a = c.schnorrSign(msg, sk);
    const b = c.schnorrSign(msg, sk);
    // Two signatures of the same message must differ (reusing k = exposing the private key)
    expect(a.s === b.s && a.e === b.e).toBe(false);
    const pk = c.schnorrPublicKey(sk);
    expect(c.schnorrVerify(pk, msg, a)).toBe(true);
    expect(c.schnorrVerify(pk, msg, b)).toBe(true);
    expect(() => c.schnorrSign(msg, sk, 0n)).toThrow(/nonce/);
    expect(() => c.schnorrSign(msg, 0n)).toThrow(/private key/);
    expect(() => c.schnorrSign(msg, c.EC_ORDER)).toThrow(/private key/);
  });

  it('self-test passes', () => {
    expect(() => c.assertCryptoSelfTest()).not.toThrow();
  });
});
