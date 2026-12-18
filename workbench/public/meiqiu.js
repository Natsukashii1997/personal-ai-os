/**
 * 煤球怪（值班）· 终版精修 + 全部 10 项创新合入版
 *
 * 严格守住的基础红线：
 *   - 26×26 大方格（一格 4 像素）、轮廓、配色、斜切亮面、竖条黄眼一格不改，待机 56×50 画布与原版逐像素 100% 一致；
 *   - 平和节奏保留（24～42 秒日常、5～9 分钟彩蛋、10～16 分钟溜达、CALM = 1.4）；
 *   - 系统开启「减少动态效果」时直接给清晰定格结果。
 *
 * 已合入的全部精修与创新：
 *   - A 类像素精修 + B1（徽章留缝削角）/ B2（Agent 记号上浮高光）/ B3（报告页小煤球弯眼错拍蹦）；
 *   - 情境形态：融化黑泥 low（电池稳居头顶）+ 凝结再泄气 low_play、点灯戴睡帽守夜班 host、伸手戳插头冒火花 offline、右侧插旗 + 左手递报告 both；
 *   - 多 Agent 协作：三家性格化小煤球（Claude 停步思考 / Codex 疾跑快敲 / Antigravity 反重力浮空地影）+ 审查退回返修事件 reject + 收工闪白合成报告；
 *   - 空间与发呆彩蛋：吹像素方泡泡 bubble、叠叠乐分裂 stack、贴边溜达/趴框角/圆角后侧探 roam、字符阵涟漪/摘星钩子（onRipple / onPickStar）；
 *   - 软体物理与跨页故事：拔萝卜悬空扑腾 + 自由落体果冻二次回弹、持续摸头融化冒桃心、光标听声辨位动耳、发送双手举顶任务方块搬家 → 报告页冒头闪白展开交卷；
 *   - 真实时段陪伴（上午暖橙热杯 / 下午蓝白条纹杯 / 深夜弯月小灯，可通过 env.ambient / env.timeSlot 启用）。
 */
(() => {
  if (window.MeiqiuDuty) return;
  const PX = 4, COLS = 56, ROWS = 50, CX = 28, GY = 38;
  const U = 0.75;
  const UNIT = 200 / 26, BOTTOM = 22;
  const BODY = new Path2D('M100 47.2C110.2 47.2 117.2 50.4 122.4 49.4C129.6 47.9 136.4 33.1 147.2 33.1C159.4 33.1 163.8 48.2 164.6 74.6C164.9 82.8 180 95.8 180 118C180 145.6 158 167.2 100 167.2C42 167.2 20 145.6 20 118C20 95.8 35.1 82.8 35.4 74.6C36.2 48.2 40.6 33.1 52.8 33.1C63.6 33.1 70.4 47.9 77.6 49.4C82.8 50.4 89.8 47.2 100 47.2Z');
  const C = {
    hi: '#3a404b', body: '#1f232b', deep: '#121419', rim: '#0a0b0e', eye: '#ffd966', eyeHi: '#fff4c8', off: '#7d8491',
    indigo: '#5856d6', indigoL: '#8583e8', indigoD: '#403ea8', slate: '#56698f', slateL: '#8296bb', slateD: '#3e4d6b',
    amber: '#e8930c', amberL: '#f5ab35', amberD: '#b56f00',
    grey: '#aeaeb2', greyL: '#d6d6db', greyD: '#68686d', paper: '#ffffff', ink: '#1d1d1f',
    pink: '#ee6f82', pinkD: '#c94f64', pinkL: '#f9b6c0',
    claude: '#d97757', claudeL: '#f0a388', codex: '#6b5cf5', codexL: '#9e94fa', agy: '#3b9ae8', agyL: '#7ec0f5',
  };
  const probe = document.createElement('canvas').getContext('2d');
  const RM = matchMedia('(prefers-reduced-motion: reduce)');
  const still = () => RM.matches;
  const rnd = (a, b) => a + Math.random() * (b - a), pick = l => l[Math.floor(Math.random() * l.length)], clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const at = (t, l) => { for (const [ms, v] of l) { if (t < ms) return v; t -= ms; } return l.at(-1)[1]; };
  const flip = (t, ms) => Math.floor(t / ms) % 2;

  /* ───── 道具与特殊形态：严守 4px 像素格 ───── */

  const art = (w, h, draw) => {
    const m = Array.from({ length: h }, () => Array(w).fill('.'));
    draw((c, x, y, ww = 1, hh = 1) => { for (let j = y; j < y + hh; j += 1) for (let i = x; i < x + ww; i += 1) if (m[j]?.[i] !== undefined) m[j][i] = c; });
    return m.map(l => l.join(''));
  };
  const DIGITS = ['### #.# #.# #.# ###', '.#. ##. .#. .#. ###', '### ..# ### #.. ###', '### ..# .## ..# ###', '#.# #.# ### ..# ..#', '### #.. ### ..# ###', '### #.. ### #.# ###', '### ..# ..# .#. .#.', '### #.# ### #.# ###', '### #.# ### ..# ###'].map(s => s.split(' '));
  const PLUS = ['...', '.#.', '###', '.#.', '...'];
  const BADGE = {
    listening: ['11111', '12121', '12121', '12221', '11111'],
    curious: ['11111', '12221', '11121', '11211', '11111', '11211', '11111'],
    happy: ['1111111', '1221221', '1222221', '1122211', '1112111', '1111111'],
  };
  const BADGE_B = {
    listening: ['.111.', '12121', '12121', '12221', '.111.'],
    curious: ['.111.', '12221', '11121', '11211', '11111', '11211', '.111.'],
    happy: ['.11111.', '1221221', '1222221', '1122211', '1112111', '.11111.'],
  };

  // 融化黑泥与摸头融化形态（24×7 / 24×8）
  const PUDDLE_FLAT = [
    '......RRRRRRRRRRRR......',
    '...RRRHHHHHHHHBBBBBRR...',
    '..RHHHHHHBBBBBBBBBBBBR..',
    '.RHHHHBBeebBBBBBeebBBDR.',
    'RRHBBBBBeebBBBBBeebBBDDR',
    'RBBBBBBBBBBBBBBBBBBDDDDR',
    'RRRRRRRRRRRRRRRRRRRRRRRR',
  ];
  const PUDDLE_PUFF = [
    '.......RRRRRRRRRR.......',
    '....RRRHHHHHHHHBBBRR....',
    '..RRHHHHHBBBBBBBBBBBRR..',
    '.RHHHHBBBBBBBBBBBBBBBDR.',
    '.RHHBBBeebBBBBBeebBBBDDR',
    'RRBBBBBeebBBBBBeebBBDDDR',
    'RBBBBBBBBBBBBBBBBBBDDDDR',
    'RRRRRRRRRRRRRRRRRRRRRRRR',
  ];
  const PUDDLE_BLISS = [
    '......RRRRRRRRRRRR......',
    '...RRRHHHHHHHHBBBBBRR...',
    '..RHHHHHHBBBBBBBBBBBBR..',
    '.RHHHBBe.eBBBBBe.eBBBDR.',
    'RRHBBppBeBBBppBBeBppBDDR',
    'RBBBBBBBBBBBBBBBBBBDDDDR',
    'RRRRRRRRRRRRRRRRRRRRRRRR',
  ];
  const PUDDLE_PAL = { R: C.rim, H: C.hi, B: C.body, D: C.deep, e: C.eye, b: C.body, p: C.pink };

  // 紧凑圆角后侧探形态（11×12 = 44×48px）
  const PEEK_SIDE = (blink = false) => [
    '..RRRRR....',
    '.RHHHHHRR..',
    '.RHHHHHHHR.',
    '.RHHHHHBR..',
    '.RHHeeBBR..',
    blink ? '.RHHBBBBR..' : '.RHHeeBBR..',
    '.RBBBBBBR..',
    '.RBBeeBBR..',
    blink ? '.RBBBBBBR..' : '.RBBeeBBR..',
    '.RBBBBBDR..',
    '.RBBBBBDRR.',
    '..RRRRRRR..',
  ];

  const P = {
    badge: (k, expBadge) => {
      const m = (expBadge ? BADGE_B : BADGE)[k];
      return { cell: 1, x: (expBadge ? 14 : 13) - m[0].length, y: expBadge ? 19 : 16, pal: { 1: '#181b22', 2: C.eye }, map: m };
    },
    laptop: (n, lit, t = 0, freeze = false) => {
      const count = Math.min(3, n);
      const xs = [[5], [4, 6], [3, 5, 7]][count - 1];
      const pulse = !freeze && count > 1 ? Math.floor(t / 550) % count : -1;
      return {
        x: -30, y: 9, top: true,
        pal: { o: '#96969f', s: '#c3c3ca', h: '#dcdce2', d: '#aeafb8', L: C.indigo, l: C.indigoL, b: '#74747e' },
        map: art(11, 7, r => {
          r('o', 2, 0, 7, 1); r('o', 1, 1, 9, 5); r('h', 2, 1, 7, 1); r('s', 2, 2, 7, 3); r('d', 2, 5, 7, 1);
          xs.forEach((x, idx) => r((pulse >= 0 ? idx === pulse : !lit) ? 'l' : 'L', x, 3));
          r('b', 0, 6, 11, 1);
        }),
      };
    },
    sign: (n, y) => ({
      x: 11, y,
      pal: { a: C.amber, l: C.amberL, d: C.amberD, k: C.ink, s: '#7c7c84', c: '#55555d' },
      map: art(9, 20, r => {
        r('s', 4, 8, 1, 12); r('c', 4, 8, 1, 1);
        r('a', 1, 0, 7, 8); r('a', 0, 1, 9, 6); r('l', 1, 0, 7, 1); r('d', 1, 7, 7, 1);
        (n > 9 ? [[9, 1], [PLUS, 5]] : [[n, 3]]).forEach(([g, x]) => (Array.isArray(g) ? g : DIGITS[g]).forEach((line, j) => [...line].forEach((ch, i) => ch === '#' && r('k', x + i, 1 + j))));
      }),
    }),
    // 同时有待定与新报告时：右侧框沿独立待定小旗
    flag: (n, y = 18) => ({
      cell: 1, x: 10, y,
      pal: { a: C.amber, l: C.amberL, d: C.amberD, k: C.ink, s: '#7c7c84', c: '#55555d' },
      map: art(9, y, r => {
        r('s', 4, 8, 1, y - 8); r('c', 4, 8, 1, 1);
        r('a', 1, 0, 7, 8); r('a', 0, 1, 9, 6); r('l', 1, 0, 7, 1); r('d', 1, 7, 7, 1);
        (n > 9 ? [[9, 1], [PLUS, 5]] : [[n, 3]]).forEach(([g, x]) => (Array.isArray(g) ? g : DIGITS[g]).forEach((line, j) => [...line].forEach((ch, i) => ch === '#' && r('k', x + i, 1 + j))));
      }),
    }),
    paper: (ok, y, x = 12, cell = false, flash = false) => ({
      x, y, cell, top: cell,
      pal: flash
        ? { g: C.eyeHi, w: C.eyeHi, i: C.eyeHi, l: C.eyeHi }
        : { g: '#8e8e96', w: C.paper, i: ok ? C.indigo : C.amber, l: '#cfcfd5' },
      map: ['gggggg..', 'gwwwwgg.', 'gwiiwglg', 'gwiiwwwg', 'gwwwwwwg', 'gwllllwg', 'gwwwwwwg', 'gwlllwwg', 'gggggggg'],
    }),
    pkg: (x, y, flash = false) => ({
      cell: 1, x, y, top: true,
      pal: flash ? { a: C.eyeHi, h: C.eyeHi, d: C.eyeHi, r: C.eyeHi } : { a: C.indigo, h: C.indigoL, d: C.indigoD, r: C.paper },
      map: ['hhrah', 'harah', 'rrrrr', 'aarad', 'aardd'],
    }),
    moon: () => ({ x: -28, y: 25, pal: { m: '#85858e', l: '#b4b4bb' }, map: ['..mmm..', '.mml...', 'mml....', 'ml.....', 'mml...m', '.mmllm.', '..mmm..'] }),
    nightcap: (droop = 0) => ({
      cell: 1, x: -7, y: 15 - droop, top: true,
      pal: { d: C.slateD, s: C.slate, l: C.slateL, w: C.paper, g: C.greyL },
      map: droop
        ? ['......dddd......', '....ddllssdd....', '...dlssssssdd...', '..dssssssssssd..', '.dggggggggggssd.', '..ddddddddddwwg.', '............ww..']
        : ['.....ddddd......', '...ddlllssdd....', '..dllsssssssd...', '.dssssssssssdd..', '.dggggggggggww..', '..ddddddddddww..'],
    }),
    lamp: (on = true) => ({
      cell: 1, x: -20, y: 12, top: true,
      pal: { d: '#4f4f57', g: '#7c7c84', l: '#aeaeb2', y: on ? C.eye : '#9a9aa2', w: on ? C.eyeHi : '#cfcfd5' },
      map: ['..dddd..', '.dggggd.', 'dgllllgd', 'dddwwddd', '...yy..d', '.......d', '.......d', '.......d', '......dd', '.....ddd', '....dddd', '...ddddd'],
    }),
    moonLamp: (flicker = false) => ({
      cell: 1, x: -21, y: 15, top: true,
      pal: { d: '#4f4f57', y: flicker ? C.eyeHi : C.eye, w: C.eyeHi },
      map: ['..dddd..', '.dd..dd.', '.d....d.', '.d...yy.', '.d..yw..', '.d..yy..', '.d...yy.', '.d......', '.d......', '.d......', '.d......', '.d......', 'ddd.....', 'dddd....', 'ddddd...'],
    }),
    mugWarm: (steamStep = 0) => ({
      cell: 1, x: -18, y: 10, top: true,
      pal: { g: '#7c7c84', w: C.paper, l: '#dcdce2', c: C.claude, s: '#b8b8c0' },
      map: [
        steamStep === 0 ? '..s..s..' : steamStep === 1 ? '.s..s...' : '..s...s.',
        steamStep === 0 ? '.s..s...' : steamStep === 1 ? '..s..s..' : '.s..s...',
        '..s..s..', '........', 'gggggg..', 'gccccgg.', 'gwwwwg.g', 'gwwwlgg.', 'gwwllg..', 'gggggg..',
      ],
    }),
    mugBlue: () => ({
      cell: 1, x: -18, y: 10, top: true,
      pal: { g: '#7c7c84', w: C.paper, l: '#dcdce2', b: C.agy },
      map: ['........', '........', '........', '........', 'gggggg..', 'gbbbbgg.', 'gwwwwg.g', 'gwwwlgg.', 'gwwllg..', 'gggggg..'],
    }),
    zzz(t) {
      const k = Math.floor(t / 500) % 4, z = ['zzzz', '..z.', '.z..', 'zzzz'];
      return [k > 0 && { x: -2, y: 22, pal: { z: C.greyD }, map: z }, k > 1 && { x: 6, y: 27, pal: { z: '#97979f' }, map: z }].filter(Boolean);
    },
    // 没电电池稳稳在黑泥头顶正上方
    battery: (on, puff = false) => ({ cell: 1, x: -5, y: puff ? 14 : 13, top: true, pal: { g: C.greyD, m: on ? C.amber : '#c8c8ce', w: C.paper }, map: ['gggggggggg.', 'gmwwwwwwwgg', 'gmwwwwwwwgg', 'gggggggggg.'] }),
    plug: (shift = 0) => ({ cell: 1, x: -26 - shift, y: 5, top: true, pal: { g: C.greyD, l: '#a5a5ad', h: '#75757e', d: '#4f4f57' }, map: ['..hhh...........', 'lldddg..........', '..dddgg...ggg...', 'lldddg.ggg...ggg', '..ddd...........'] }),
    spark: (frame = 0) => ({ cell: 1, x: -27, y: 8, top: true, pal: { y: C.eye, w: C.eyeHi, a: C.amber }, map: frame === 0 ? ['..w..', '.wyw.', '..a..'] : ['y...y', '.....', 'a...y'] }),
    block: ([a, h, d], y, x = -2) => ({ x, y, top: true, pal: { a, h, d }, map: ['hha', 'haa', 'aad'] }),
    heart: (x, y, big) => ({ x, y, pal: { p: C.pink, d: C.pinkD, l: C.pinkL }, map: big ? ['.pp.pp.', 'plppppp', 'ppppppp', '.ppppd.', '..ppd..', '...d...'] : ['p.p', 'ppp', '.p.'] }),
    note: (x, y) => ({ x, y, pal: { n: '#5f5f68' }, map: ['.nn.', '.n.n', '.n..', 'nn..', 'nn..'] }),
    star: (x, y, small = false) => small ? ({ x: x + 1, y: y - 1, pal: { s: C.eyeHi }, map: ['s'] }) : ({ x, y, pal: { s: C.eye, h: C.eyeHi, d: '#e6b443' }, map: ['.h.', 'shs', '.d.'] }),
    bubble: (stage, x, y) => {
      if (stage === 0) return { cell: 1, x, y, top: true, pal: { g: '#8e8e96', h: '#d6d6db', w: C.paper }, map: ['ggg', 'hwg', 'ggg'] };
      if (stage === 1) return { cell: 1, x: x - 1, y: y + 1, top: true, pal: { g: '#8e8e96', h: '#d6d6db', w: C.paper }, map: ['.ggg.', 'ghwwg', 'gwwwg', 'gwwwg', '.ggg.'] };
      return { cell: 1, x: x - 1, y: y + 1, top: true, pal: { g: '#8e8e96', h: '#b4b4bb' }, map: ['g...g', '.....', '.....', '.....', 'h...h'] };
    },
    dots: (n, x, y) => ({ cell: 1, x, y, top: true, pal: { g: C.greyD }, map: [n >= 3 ? 'g.g.g' : n === 2 ? 'g.g..' : 'g....'] }),
    reject: (x, y) => ({ cell: 1, x, y, top: true, pal: { a: C.amber, d: C.amberD }, map: ['a', 'a', '.', 'd'] }),
  };

  const CREW = [
    { name: 'Claude', pal: { a: C.claude }, map: ['a.a', '.a.', 'a.a'] },
    { name: 'Codex', pal: { a: C.codex }, map: ['.a.', 'aaa', 'aaa'] },
    { name: 'Antigravity', pal: { a: C.agy }, map: ['.a.', 'aaa', 'a.a'] },
  ];
  const CREW_B = [
    { name: 'Claude', pal: { a: C.claude, h: C.claudeL }, map: ['a.a', '.h.', 'a.a'] },
    { name: 'Codex', pal: { a: C.codex, h: C.codexL }, map: ['.h.', 'haa', 'aaa'] },
    { name: 'Antigravity', pal: { a: C.agy, h: C.agyL }, map: ['.h.', 'haa', 'a.a'] },
  ];
  const BLOCKS = [[C.indigo, C.indigoL, C.indigoD], [C.slate, C.slateL, C.slateD], [C.grey, '#cfcfd4', '#88888f']];

  /* ───── 变身 ───── */

  const EGGS = [
    { pal: { k: C.rim, b: '#ffad4d', o: '#1f4fa3', s: '#2c2163' }, map: ['.....kkkk.....', '...kkbbbbkk...', '..ksobbbbook..', '..koooobbook..', '.kbooooooobbk.', '.kbbbooooobbk.', 'ksbbbbbooobbsk', 'koobbbbbbbbbsk', 'kooooobbbbbosk', 'ksoooooooooook', 'kbbbooooooobbk', 'kbbbbbbbbbbbbk', 'ksobbbbbbbbosk', 'ksoooobbbooosk', '.ksoooooooosk.', '..kkbbbbbbkk..', '....kkkkkk....'] },
    { pal: { k: C.rim, b: '#e3d7fb', o: '#3f37b5', s: '#a9a7ee' }, map: ['.....kkkk.....', '...kkboobkk...', '..ksbbobbbsk..', '..kbbbbbbbsk..', '.ksbboobbbosk.', '.kbbooobbbbok.', 'kobbooobbbbbsk', 'koobbbbbbbbbsk', 'koobbbbbboobbk', 'kobbbbbbooobsk', 'ksbboobbboobsk', 'kbbooobbbbbbsk', 'kbbboobbbbbosk', 'ksbbbbbbbboosk', '.ksbbboobbbsk.', '..kksooobskk..', '....kkkkkk....'] },
    { pal: { k: C.rim, b: '#fbfdd0', o: '#4fce34', s: '#c3eda9' }, map: ['.....kkkk.....', '...kkbbookk...', '..ksbbbooosk..', '..koobbbobsk..', '.koooobbbbbsk.', '.ksoobbbbbbsk.', 'ksbbbbbbbbbbsk', 'ksbbbbbbooobsk', 'kbbbbbbooooosk', 'koobbbbooooobk', 'kooobbbbooobsk', 'kooobbbbbbbbsk', 'koobbbbbbbbosk', 'ksbbbboobbbosk', '.ksbbooobbsk..', '..kksoobbskk..', '....kkkkkk....'] },
    { pal: { k: C.rim, b: '#fff5dc', o: '#9b6789', s: '#d3bac0' }, map: ['.....kkkk.....', '...kkobbbkk...', '..koobbbbbsk..', '..kobbbbbook..', '.ksbbbbbboosk.', '.ksbbbbbbbook.', 'ksbbbooobbbbsk', 'kbbboooobbbbsk', 'kbbboooobbbbsk', 'ksbbbooobbbbbk', 'kobbbbbbbbbosk', 'koobbbbbbboook', 'koobbbbbbboosk', 'ksbbbboobbbbsk', '.ksbboooobbsk.', '..kksooobskk..', '....kkkkkk....'] },
  ];
  const CRACK = [[1, 8], [2, 7], [3, 8], [4, 9], [5, 8], [6, 7], [7, 8], [8, 9], [9, 8], [10, 7], [11, 8], [12, 7]];
  const egg = (kind, lean = 0, crack = 0) => {
    const { pal, map } = EGGS[kind], m = map.map(r => [...r]);
    CRACK.slice(0, crack * 4).forEach(([x, y]) => { m[y][x] = 'k'; });
    return { pal, map: m.map(r => r.join('')), lean };
  };
  const EARED = [
    'k..............................................k', 'kk.....kkkkkkk....................kkkkkkk.....kk', 'kek..kkeeeeeeekk................kkeeeeeeekk..kek',
    'keeekkekkkeeeeekk..............kkeeeeekkkekkeeek', 'keeekiiiiikeeeeeek............keeeeeekiiiiikeeek', 'keeekiiiiiikkkeeeek..........keeeekkkiiiiiikeeek',
    '.keekiiiik....kkeeekkkkkkkkkkeeekk....kiiiikeek.', '.keekiiiik......keekeeeeeeeekeek......kiiiikeek.', '..kekiiik......kkkeekeeeeeekeekkk......kiiikek..',
    '..kkeiikk....kkeeekeekeeeekeekeeekk....kkiiekk..', '....kkk.....keeeeeeeeeeeeeeeeeeeeeek.....kkk....', '...........keeeeeeeeeeeeeeeeeeeeeeeek...........',
    '..........kkeeeeeeeeeeeeeeeeeeeeeeeekk..........', '..........keeeeeeeeeeeeeeeeeeeeeeeeeek..........', '.........kkeeeeeeeeeeeeeeeeeeeeeeeeeekk.........',
    '.........keeeeeeeeeeeeeeeeeeeeeeeeeeeek.........', '........keeeeeeeeeeeeeeeeeeeeeeeeeeeeeek........', '........keeeeeeeeeeeeeeeeeeeeeeeeeeeeeek........',
    '.......keeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeek.......', '.......keeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeek.......', '......keeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeek......',
    '......keeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeek......', '......keeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeek......', '.....keeeeeeeeeeeeeeeeeeeeeeeeeekkekeeeeeek.....',
    '.....keeeeekeekeeeeeeeeeeeeeeeekaakakeeeeek.....', '......keeekakkakekeeeekkkkkeeeekkkkakeeeek......', '......keeekakeeekakkkkeeeeekkkkakeekeqeeek......',
    '.......keqekeeeeekeeeeeeeeeeeeekeeeeeeeek.......', '.......kkeeeeeeeeeeeeeeeeeeeeeeeeeeeeeqkk.......', '........kkeeeeeeeeeeeeeeeeeeeeeeeeeeqqkk........',
    '..........kkeeeeeeeeeeeeeeeeeeeeeeqqkk..........', '...........kkqqqqeeeeeeeeeeeeeeqqqqkk...........', '.............kkkqqqqqqqqqqqqqqqqkkk.............',
    '................kkkkkqqqqqqkkkkk................', '.....................kkkkkk.....................'];
  const EYES = [[10, ['...kkkk..', '..kwwddk.', 'kkdwwkdk.', '.kdrkkdk.', '.krrkkdkk', '..krrwrkk', '...kkkkkk']], [29, ['...kkkk..', '..kwdddk.', '.kwwdkdkk', '.kwwkkdk.', 'kkdkkwkk.', 'kkrrrrk..', 'kkkkkk...']]], SHUT = ['', '', '', '', '.kkkkkk.'];
  const eared = ({ look = 0, shut = false } = {}) => {
    const m = EARED.map(r => [...r]);
    EYES.forEach(([x, eye]) => (shut ? SHUT : eye).forEach((r, j) => [...r].forEach((c, i) => { if (c !== '.') m[15 + j][x + i + look] = c; })));
    return { pal: { k: C.rim, e: '#fbe2da', i: '#f8cbd0', q: '#f5a5ad', a: '#fdf3c4', w: C.paper, r: '#ee463d', d: '#5b2026' }, map: m.map(r => r.join('')), lean: 0, drop: 3, fine: 2 };
  };
  const MORPH = [[0, 1], [0, 0], [0, 1], [1, 1], [0, 1], [1, 1], [1, 0], [1, 1]], MORPH_MS = 110 * MORPH.length;
  const morph = (t, from, to) => { const [k, white] = MORPH[Math.floor(t / 110)]; return { dy: 0, ...(k ? to : from), white: !!white }; };
  const CURL = { eye: 'shut', pawL: null, pawR: null };
  const LINES = [['感觉……要进化了！', '……没憋出来'], ['攒够能量就进化', '还差亿点点'], ['等下一单干完，我就进化', '说话算话'], ['我要变身了，别眨眼！', '你眨眼了']];

  /* ───── 动作表 ───── */

  const UP = { pawL: { y: 9, x: -2 }, pawR: { y: 9, x: 2 } };
  const MELT_FORM = puff => ({ form: { map: puff ? PUDDLE_PUFF : PUDDLE_FLAT, pal: PUDDLE_PAL, drop: 0 } });

  const ACTS = {
    idle: { f: t => ({ dy: flip(t, 1300) }), still: {} },
    blink: { ms: 220, f: t => ({ eye: at(t, [[60, 'half'], [100, 'shut'], [60, 'half']]) }), still: {} },
    wink2: { ms: 480, f: t => ({ eye: at(t, [[130, 'shut'], [170, 'open'], [130, 'shut'], [50, 'open']]) }), still: {} },
    glanceL: { ms: 1500, f: () => ({ gx: -1 }), still: {} },
    twitch: { ms: 340, f: t => ({ ears: [0, at(t, [[85, -16], [85, 8], [85, -16], [85, 8]])] }), still: {} },
    enter: { ms: 1150, f: t => ({ sink: at(t, [[83, 27], [83, 23], [420, 20], [83, 15], [83, 10], [83, 6], [83, 7], [200, 8]]), eye: t < 740 ? 'open' : 'tall', gx: at(t, [[330, 0], [140, -1], [140, 1], [500, 0]]), ...(t < 670 ? { pawL: null, pawR: null } : {}) }), still: {} },
    // 跨页搬家：任务页发送后双手高举靛蓝方块顶在头顶（全程零遮挡眼睛），钻进框沿搬家
    duck: { ms: 1350, f: t => {
      if (t < 320) return { sink: 8, eye: 'tall', gy: -1, pawL: { x: 2, y: 11 }, pawR: { x: -2, y: 11 }, props: [P.pkg(-2, t < 160 ? 12 : 16)] };
      if (t < 720) { const bob = flip(t, 180); return { sink: 8, eye: 'happy', dy: bob, pawL: { x: 4, y: 13 + bob }, pawR: { x: -4, y: 13 + bob }, props: [P.pkg(-2, 16 + bob)] }; }
      const k = t - 720;
      const sk = at(k, [[120, 12], [120, 18], [130, 24], [260, 32]]);
      const py = 16 - Math.round((sk - 8) * 0.75);
      const hy = 13 - (sk - 8);
      return { sink: sk, eye: k < 160 ? 'squint' : 'open', pawL: hy > 0 ? { x: 4, y: hy } : null, pawR: hy > 0 ? { x: -4, y: hy } : null, props: py > 1 ? [P.pkg(-2, py)] : [] };
    }, still: {} },
    // 报告页冒头展开交卷：双手顶着靛蓝方块从报告框沿冒头 → 轻抛闪白展开成做成报告
    unfold: { ms: 1650, f: t => {
      if (t < 820) {
        const sk = at(t, [[140, 24], [140, 17], [140, 11], [140, 7], [260, 8]]);
        const drop = Math.round(Math.max(0, sk - 8) * 0.75);
        const hy = 13 - Math.max(0, sk - 8);
        return { sink: sk, eye: 'tall', gy: -1, pawL: hy > 1 ? { x: 4, y: hy } : null, pawR: hy > 1 ? { x: -4, y: hy } : null, props: 16 - drop > 1 ? [P.pkg(-2, 16 - drop)] : [] };
      }
      const k = t - 820;
      const flash = k >= 260 && k < 560 && flip(k, 85);
      const props = k < 420 ? [P.pkg(Math.round((k / 420) * 6), 17 + Math.floor(k / 150), flash)] : [P.paper(true, 20, 9, true, flash)];
      return { sink: 8, eye: 'wide', gx: 1, gy: -1, dy: k < 340 ? 2 : 0, pawL: { x: -1, y: 9 }, pawR: { x: 4, y: 11 }, props };
    }, still: { eye: 'happy' } },
    nod: { ms: 240, f: t => ({ dy: at(t, [[160, -1], [80, 0]]), gy: 1, pawL: { x: -1 } }), still: {} },
    drum: { ms: 170, f: (t, o) => ({ gy: 1, gx: o.gx ?? -1, badge: 'listening', ...(o.n % 2 ? { pawL: { x: -2, y: 2 } } : { pawR: { x: 1, y: 2 } }) }), still: {} },
    hop: { ms: 580, f: t => ({ dy: at(t, [[83, -1], [83, 3], [166, 6], [83, 3], [83, -1], [82, 0]]), sy: at(t, [[83, 0.88], [330, 1.06], [83, 0.86], [84, 1]]), sx: at(t, [[83, 1.08], [330, 0.95], [83, 1.1], [84, 1]]), ears: at(t, [[83, [-8, -8]], [330, [10, 10]], [83, [-10, -10]], [84, [0, 0]]]), eye: 'happy', badge: 'happy' }), still: { eye: 'happy' } },
    cheer: { ms: 2100, f: t => ({ dy: at(t % 560, [[83, 0], [83, 3], [165, 5], [83, 3], [146, 0]]), eye: 'happy', pawL: { y: 8 + flip(t, 140) * 2, x: -2 }, pawR: { y: 8 + flip(t + 140, 140) * 2, x: 2 } }), still: { eye: 'happy', ...UP } },
    shake: { ms: 760, f: t => ({ dx: at(t, [[95, -2], [95, 2], [95, -2], [95, 2], [95, -1], [95, 1], [190, 0]]), eye: 'half', eyeR: 'open', badge: 'curious' }), still: { eye: 'half', eyeR: 'open' } },
    tilt: { ms: 1700, f: t => ({ lean: at(t, [[83, 1], [83, 2], [1360, 3], [87, 2], [87, 1]]), ears: at(t, [[166, [0, 0]], [1360, [6, -6]], [174, [0, 0]]]), eyeR: 'half', badge: 'curious' }), still: { lean: 3, eyeR: 'half' } },
    purr: { f: t => (t > 2600 ? { form: { map: PUDDLE_BLISS, pal: PUDDLE_PAL, drop: 0 }, props: [P.heart(-3 + flip(t, 400), 14 + Math.floor((t % 1200) / 300), t % 1200 > 300)] } : { eye: 'content', dx: flip(t, 90), dy: 0, badge: 'happy' }), still: { eye: 'content' } },
    squash: { ms: 420, f: t => ({ sy: at(t, [[83, 0.72], [83, 0.8], [83, 1.1], [171, 1]]), sx: at(t, [[166, 1.16], [83, 0.95], [171, 1]]), eye: t < 250 ? 'squint' : 'open' }), still: { eye: 'squint' } },
    huff: { ms: 1500, f: t => ({ eye: 'mad', sx: t < 300 ? 1.1 : 1.04, dx: t < 500 ? flip(t, 83) : 0 }), still: { eye: 'mad' } },
    sulk: { ms: 2900, f: t => ({ sink: at(t, [[83, 11], [83, 16], [2300, 20], [83, 16], [83, 11], [268, 8]]), eye: t < 700 ? 'mad' : t < 2400 ? 'half' : 'open', gx: at(t, [[900, 0], [500, -1], [600, 1], [900, 0]]), pawL: null, pawR: null }), still: { eye: 'mad' } },
    pulled: { f: () => ({ eye: 'wide', pawL: null, pawR: null }), still: { eye: 'wide' } },
    // 果冻软体二次弹性回稳（拔萝卜砸回框沿时更弹）
    boing: { ms: 760, f: t => ({ sy: at(t, [[100, 0.58], [120, 1.18], [120, 0.86], [120, 1.06], [300, 1]]), sx: at(t, [[100, 1.3], [120, 0.88], [120, 1.1], [120, 0.96], [300, 1]]), eye: t < 380 ? 'squint' : 'open' }), still: {} },
    wow: { ms: 1200, f: t => ({ eye: 'wide', dy: at(t, [[83, 1], [83, 3], [83, 2], [951, 1]]), ears: [8, 8] }), still: { eye: 'wide' } },
    yawn: { ms: 1500, f: t => {
      const py = t > 166 && t < 1250 ? at(t - 166, [[120, 5], [150, 9], [560, 11], [150, 7], [104, 3]]) : null;
      return { eye: t > 250 && t < 1150 ? 'squint' : 'sleep', sy: at(t, [[166, 1], [166, 1.05], [250, 1.11], [450, 1.14], [166, 1.06], [150, 0.96], [152, 1]]), sx: at(t, [[166, 1], [866, 0.96], [316, 1.03], [152, 1]]), ...(py !== null ? { pawL: { y: py, x: -2 }, pawR: { y: py, x: 2 } } : {}) };
    }, still: { eye: 'sleep' } },
    doze: { f: t => ({ eye: 'sleep', dy: flip(t, 1100), props: P.zzz(t) }), still: { eye: 'sleep', props: P.zzz(1100) } },
    startle: { ms: 900, f: t => ({ eye: 'wide', dy: at(t, [[83, 4], [83, 6], [83, 3], [651, 0]]), dx: t > 250 && t < 600 ? flip(t, 83) : 0 }), still: { eye: 'wide' } },
    droop: { ms: 3200, f: t => ({ eye: 'sad', ears: at(t, [[120, [-10, -10]], [140, [-22, -22]], [2940, [-30, -30]]]), sy: at(t, [[260, 0.98], [900, 0.92], [900, 0.95], [1140, 0.91]]) }), still: { eye: 'sad', ears: [-30, -30], sy: 0.92 } },
    // 融化黑泥 ↔ 糯米团凝结起立 ↔ 泄气摊平
    rise: { ms: 580, f: t => at(t, [[140, MELT_FORM(true)], [140, { sink: 5, sy: 0.72, sx: 1.2, earH: 0.4, eye: 'half' }], [150, { sink: 7, sy: 0.92, sx: 1.06, earH: 0.85 }], [150, { sy: 1.12, sx: 0.94, eye: 'tall' }]]), still: {} },
    flop: { ms: 560, f: t => at(t, [[140, { sy: 1.06, sx: 0.96, eye: 'squint' }], [140, { sink: 6, sy: 0.78, sx: 1.16, earH: 0.5, eye: 'half' }], [140, MELT_FORM(true)], [140, MELT_FORM(false)]]), still: {} },
    /* 没事时的日常 */
    heart: { ms: 2300, f: t => {
      const sway = [0, 1, 0, -1][Math.floor(t / 420) % 4];
      const props = t < 240 ? [P.heart(-1, 20, false)] : t < 1760 ? [P.heart(-4 + sway, 20 + Math.floor(t / 420), true)] : t < 2020 ? [P.heart(-2, 24, false)] : [];
      return { eye: t < 1900 ? 'content' : 'open', dy: t < 1500 ? flip(t, 250) : 0, props };
    }, still: { eye: 'content', props: [P.heart(-4, 23, true)] } },
    love: { ms: 2100, f: t => ({ eye: t < 1800 ? 'heart' : 'open', dy: at(t, [[90, 2], [90, 4], [90, 2], [1830, 0]]), ears: [8, 8], blush: t > 250 && t < 1800 }), still: { eye: 'heart', blush: true } },
    laugh: { ms: 2400, f: t => ({ eye: t < 2200 ? 'happy' : 'open', blush: t < 2200, dy: t < 2080 ? flip(t, 230) : 0, sy: t < 2080 ? (flip(t, 230) ? 1.03 : 0.96) : 1, lean: t < 2080 ? [0, 2, 2, 0, -2, -2][Math.floor(t / 115) % 6] : 0, pawL: null, pawR: null }), still: { eye: 'happy', blush: true, pawL: null, pawR: null } },
    hello: { ms: 1900, f: t => {
      const arc = [[1, 7], [2, 10], [3, 10], [2, 8]][Math.floor((t - 150) / 150) % 4];
      const pawR = t < 150 ? { x: 0, y: 4 } : t < 1550 ? { x: arc[0], y: arc[1] } : t < 1720 ? { x: 1, y: 4 } : {};
      return { eye: t < 1500 ? 'happy' : 'open', lean: t < 1650 ? 1 : 0, pawR };
    }, still: { eye: 'happy', pawR: { x: 3, y: 10 } } },
    wink: { ms: 1300, f: t => ({ eye: 'open', eyeR: at(t, [[120, 'open'], [70, 'half'], [660, 'happy'], [80, 'half'], [370, 'open']]), lean: at(t, [[120, 1], [780, 2], [120, 1], [280, 0]]), props: t > 220 && t < 960 ? [P.star(11 + Math.floor((t - 220) / 260) * 2, 18 + Math.floor((t - 220) / 220), t > 780)] : [] }), still: { eyeR: 'happy', props: [P.star(13, 20)] } },
    hum: { ms: 3400, f: t => {
      const step = Math.floor(t / 210) % 8;
      return { eye: 'content', lean: [0, 1, 2, 1, 0, -1, -2, -1][step], dy: step % 4 === 0 ? 1 : 0, props: [0, 1].filter(i => t > i * 1300 + 200 && t < i * 1300 + 1900).map(i => P.note((i ? 10 : -17) + flip(t, 300), 20 + Math.floor((t - i * 1300) / 330))) };
    }, still: { eye: 'content', props: [P.note(10, 22)] } },
    // 新增发呆日常：吹像素方泡泡（严守无嘴，靠身体吸气鼓胀）
    bubble: { ms: 4800, f: t => {
      if (t < 850) return { sx: 1.08, sy: 1.06, eye: 'squint' };
      if (t < 1750) return { eye: 'open', gy: -1, props: [P.bubble(0, -1, 18 + Math.floor((t - 850) / 280))] };
      if (t < 3000) { const k = t - 1750, bx = -1 + (flip(k, 400) ? 1 : -1); return { eye: 'open', gy: -1, gx: bx > 0 ? 1 : 0, props: [P.bubble(1, bx, 21 + Math.floor(k / 340))] }; }
      if (t < 3550) { const k = t - 3000; return { eye: 'wide', ears: [10, 10], dy: k < 220 ? 3 : 1, props: k < 240 ? [P.bubble(2, 0, 24)] : [] }; }
      return { eye: t < 4450 ? 'content' : 'open', blush: t < 4450 };
    }, still: { eye: 'open', props: [P.bubble(1, 0, 22)] } },
    hide: { ms: 7100, out: 4855, f: t => ({ dy: 0, sink: at(t, [[83, 11], [83, 16], [83, 21], [750, 26], [110, 22], [700, 20], [110, 18], [110, 16], [110, 13], [2050, 12], [83, 16], [83, 21], [500, 26], [83, 17], [83, 10], [83, 5], [83, 6], [1900, 8]]), eye: at(t, [[4100, 'open'], [300, 'wide'], [500, 'open'], [1600, 'happy'], [600, 'open']]), gx: at(t, [[2350, 0], [650, -1], [750, 1], [400, 0]]), ears: t >= 4100 && t < 4400 ? [10, 10] : at(t, [[1350, [0, 0]], [90, [-9, 0]], [90, [0, 0]], [90, [0, -9]], [90, [0, 0]]]), ...(t < 5000 ? { pawL: null, pawR: null } : {}) }), still: { eye: 'happy' } },
    stretch: { ms: 2900, f: t => ({ dy: 0, eye: t < 2150 ? 'squint' : t < 2600 ? 'content' : 'open', sy: at(t, [[110, 0.9], [380, 0.84], [110, 0.96], [110, 1.1], [110, 1.16], [1250, 1.26], [110, 1.1], [110, 0.94], [610, 1]]), sx: at(t, [[110, 1.05], [380, 1.1], [110, 1.05], [110, 1], [1360, 0.94], [110, 1], [110, 1.05], [610, 1]]), dx: t > 1150 && t < 1950 ? flip(t, 83) : 0 }), still: { eye: 'squint', sy: 1.2, sx: 0.94 } },
    /* 没事时的彩蛋 */
    egg: { ms: 8200, out: 6400, f: (t, o) => {
      if (t < MORPH_MS) return morph(t, CURL, { form: egg(o.kind) });
      if (t >= 6400 && t < 6400 + MORPH_MS) return morph(t - 6400, { form: egg(o.kind, 0, 3) }, CURL);
      if (t > 6400) return { eye: 'happy', dy: at(t - 6400 - MORPH_MS, [[83, 2], [83, 4], [83, 2], [651, 0]]) };
      const rock = [0, 1, 2, 1, 0, -1, -2, -1][Math.floor(t / 95) % 8], k = t - MORPH_MS;
      const crack = k < 2900 ? 0 : k < 3900 ? 1 : k < 4700 ? 2 : 3;
      const jolt = [2900, 3900, 4700].some(c => k >= c && k < c + 90) ? 1 : 0;
      return { dy: jolt, form: egg(o.kind, k < 700 || (k > 2200 && k < 2900) || (k > 4400 && k < 4700) ? 0 : rock, crack) };
    }, still: { form: egg(0) } },
    talk: { ms: 7200, out: 6600, f: (t, o) => {
      const [a, b] = LINES[o.kind], say = (l, n) => ({ talk: [l, l.slice(0, Math.max(0, Math.floor(n / 110)))] });
      if (t < 2600) return { eye: t < 1900 ? 'open' : 'happy', dy: t < a.length * 110 ? flip(t, 220) : 0, ...say(a, t) };
      if (t < 4100) return { ...CURL, dy: 0, eye: 'squint', dx: flip(t, 83), sy: t < 2900 ? 0.9 : 1.1, white: [3200, 3600].some(k => t >= k && t < k + 140), ...say(a, 9999) };
      return { eye: t < 5000 ? 'half' : t < 6600 ? 'content' : 'open', sy: t < 4200 ? 0.9 : 1, blush: t > 5000 && t < 6600, ...(t < 6600 ? say(b, t - 4300) : {}) };
    }, still: { talk: [LINES[0][0], LINES[0][0]] } },
    eared: { ms: 9300, out: 7400, f: t => {
      if (t < 1300) return { gx: t < 600 ? -1 : 1, dy: 0, eye: 'open' };
      const k = t - 1300;
      if (k < MORPH_MS) return morph(k, CURL, { form: eared() });
      if (t >= 7400 && t < 7400 + MORPH_MS) return morph(t - 7400, { form: eared() }, CURL);
      if (t > 7400) return { eye: 'content', gx: 1, lean: Math.floor(t / 260) % 2 ? 1 : -1 };
      return { dy: 0, form: eared({ look: at(k - MORPH_MS, [[500, 0], [1300, -1], [300, 0], [1300, 1], [2000, 0]]), shut: [1500, 3500, 3700].some(b => k >= b && k < b + 110) }) };
    }, still: { form: eared() } },
    // 新增彩蛋：叠叠乐分裂（大煤球负责首尾闪白，中间阶段由 stackKids 演出三层叠罗汉）
    stack: { ms: 7200, out: 5800, f: t => {
      if (t < 820) return { sy: 0.84, sx: 1.12, eye: 'squint', white: t > 560 && flip(t, 90) };
      if (t < 5800) return { hiddenMe: true, stackT: t - 820 };
      const k = t - 5800;
      return { white: k < 220 && flip(k, 90), sy: at(k, [[120, 0.78], [140, 1.12], [140, 0.94], [1000, 1]]), sx: at(k, [[120, 1.16], [140, 0.92], [140, 1.04], [1000, 1]]), eye: k < 1100 ? 'content' : 'open', blush: k < 1100 };
    }, still: { eye: 'content', blush: true } },
  };

  const DAILY = ['heart', 'laugh', 'hello', 'wink', 'hum', 'love', 'hide', 'stretch', 'bubble'], RARE = ['egg', 'talk', 'eared', 'stack'];

  /* ───── 画 ───── */

  const REST = { sink: 0, dx: 0, dy: 0, sx: 1, sy: 1, lean: 0, ears: [0, 0], earH: 1, eye: 'open', eyeR: null, gx: 0, gy: 0, pawL: null, pawR: null, props: null, clip: 99, form: null, white: false, partyGlint: false, shadow: false };
  const KID = ['.R......R.', 'RHR....RBR', 'RHHRRRRBBR', 'RHHHBBBBBR', 'RHHBBBBBBR', 'RHBBBBBBBR', 'RBBBBBBBDR', '.RDDDDDDR.', '..RRRRRR..'];

  class Sprite {
    constructor(kid = false, px = PX) {
      this.kid = kid;
      this.px = px;
      this.el = document.createElement('canvas');
      this.el.width = COLS;
      this.el.height = ROWS;
      this.el.style.cssText = `position:absolute;left:${-CX * px}px;top:${-GY * px}px;width:${COLS * px}px;height:${ROWS * px}px;image-rendering:pixelated;pointer-events:none`;
      this.g = this.el.getContext('2d');
      this.mask = new Uint8Array(COLS * ROWS);
    }
    draw(pose) {
      const p = { ...REST, ...pose };
      for (const k of ['sink', 'dx', 'dy', 'lean']) p[k] = Math.round(p[k] * U);
      const sig = JSON.stringify(p);
      if (sig === this.sig) return;
      this.sig = sig;
      this.clip = p.clip;
      this.mask.fill(0);
      const fine = p.form?.fine ?? 1;
      if (this.el.width !== COLS * fine) { this.el.width = COLS * fine; this.el.height = ROWS * fine; this.g.scale(fine, fine); } else this.g.clearRect(0, 0, COLS, ROWS);
      if (this.kid) this.drawKid(p); else if (p.form) this.drawForm(p); else this.drawBody(p);
      p.props?.filter(q => !q.top).forEach(q => this.stamp(q));
      if (!p.form) [p.pawL, p.pawR].forEach((q, i) => { if (q) this.hand(CX + (i ? 5 : -10) + Math.round((q.x || 0) * U), GY - 3 - Math.round((q.y || 0) * U)); });
      p.props?.filter(q => q.top).forEach(q => this.stamp(q));
    }
    drawBody(p) {
      const { g, mask: on } = this, gy = GY + p.sink - p.dy, cx = CX + p.dx, H = 18 * p.sy, src = new Float32Array(COLS * ROWS * 2);
      const ear = p.ears.map(d => clamp((1 + d / 34) * p.earH, 0.15, 1.45));
      for (let y = 0; y < ROWS; y += 1) for (let x = 0; x < COLS; x += 1) {
        const X = (x + 0.5 - cx - Math.round(p.lean * (gy - y) / H)) / p.sx + 13;
        let Y = (y + 0.5 - gy) / p.sy + BOTTOM;
        const e = ear[X < 13 ? 0 : 1];
        if (e !== 1 && Y < 7.5 && Math.abs(X - 13) > 2.6) Y = 7.5 - (7.5 - Y) / e;
        if (!probe.isPointInPath(BODY, X * UNIT, Y * UNIT)) continue;
        const i = y * COLS + x;
        on[i] = 1; src[i * 2] = X - 0.5; src[i * 2 + 1] = Y - 0.5;
      }
      for (let i = COLS; i < on.length - COLS; i += 1) if (on[i] && on[i - 1] + on[i + 1] + on[i - COLS] + on[i + COLS] < 2) on[i] = 0;
      for (let y = 0; y < Math.min(ROWS, p.clip); y += 1) for (let x = 0; x < COLS; x += 1) {
        const i = y * COLS + x;
        if (!on[i]) continue;
        const edge = !on[i - 1] || !on[i + 1] || !on[i - COLS] || !on[i + COLS];
        g.fillStyle = edge ? C.rim : p.white ? C.eyeHi : (src[i * 2] + src[i * 2 + 1]) / 52 < 0.42 ? C.hi : src[i * 2 + 1] > 18.01 ? C.deep : C.body;
        g.fillRect(x, y, 1, 1);
      }
      if (p.white) return;
      const top = Math.round(gy - 11 * p.sy) + p.gy, sh = Math.round(p.lean * 0.55);
      if (p.blush && top + 3 < p.clip) { g.fillStyle = C.pink; for (const x of [-7, 5]) g.fillRect(cx + x + sh, top + 3, 2, 1); }
      [[-5, p.eye], [2, p.eyeR || p.eye]].forEach(([ex, k], i) => this.eye(k, Math.round(cx + ex * p.sx) + sh + p.gx, top, i, p.clip));
    }
    drawForm({ form: { map, pal, lean = 0, drop = 0, fine = 1 }, white, dx, dy, clip }) {
      const h = map.length, u = 1 / fine, x0 = CX - map[0].length * u / 2 + dx;
      map.forEach((r, j) => {
        const y = GY - (h - drop - j) * u - dy, sh = h > 1 ? Math.round(lean * (h - 1 - j) / (h - 1)) : 0;
        if (y < clip) [...r].forEach((c, i) => {
          if (c === '.') return;
          const x = x0 + sh + i * u;
          if (y >= 0 && y < ROWS && x >= 0 && x < COLS) this.mask[Math.floor(y) * COLS + Math.floor(x)] = 1;
          this.g.fillStyle = white && c !== 'k' && c !== 'R' ? C.eyeHi : pal[c];
          this.g.fillRect(x, y, u, u);
        });
      });
    }
    eye(kind, x, top, right, clip) {
      const { g } = this, px = (a, b, w = 1, h = 1, c = C.eye) => { if (b >= clip) return; g.fillStyle = c; g.fillRect(a, b, w, Math.min(h, clip - b)); };
      const bar = (a, b, w, h) => { px(a, b, w, h); px(a, b, 1, 1, C.eyeHi); };
      if (kind === 'open') bar(x, top, 2, 4);
      else if (kind === 'tall') bar(x, top - 1, 2, 5);
      else if (kind === 'wide') bar(x - (right ? 0 : 1), top - 1, 3, 5);
      else if (kind === 'half') px(x, top + 1, 2, 2);
      else if (kind === 'shut') px(x, top + 2, 2, 1);
      else if (kind === 'sleep') px(x - (right ? 0 : 1), top + 2, 3, 1);
      else if (kind === 'off') px(x, top + 2, 2, 1, C.off);
      else if (kind === 'heart') { const a = x - (right ? 0 : 1); px(a, top, 1, 2, C.pink); px(a + 2, top, 1, 2, C.pink); px(a + 1, top + 1, 1, 2, C.pink); px(a, top, 1, 1, C.pinkL); }
      else if (kind === 'happy') { const a = x - (right ? 0 : 1); px(a, top + 2); px(a + 1, top + 1); px(a + 2, top + 2); }
      else if (kind === 'content') { const a = x - (right ? 0 : 1); px(a, top + 1); px(a + 1, top + 2); px(a + 2, top + 1); }
      else if (kind === 'squint') { const o = right ? 1 : 0; px(x + o, top); px(x + 1 - o, top + 1); px(x + o, top + 2); }
      else { const inner = (kind === 'mad') !== !!right; px(x + (inner ? 0 : 1), top, 1, 3); px(x + (inner ? 1 : 0), top + 1, 1, 2); }
    }
    drawKid(p) {
      const { g } = this, x0 = CX - 5 + p.dx, y0 = GY - KID.length - p.dy, ey = y0 + 3;
      if (p.shadow && p.dy > 0) { g.fillStyle = '#dcdce2'; g.fillRect(CX - 2 + p.dx, GY - 1, 4, 1); }
      KID.forEach((r, j) => [...r].forEach((c, i) => {
        if (c === '.') return;
        this.mask[(y0 + j) * COLS + x0 + i] = 1;
        g.fillStyle = { R: C.rim, H: C.hi, B: C.body, D: C.deep }[c];
        g.fillRect(x0 + i, y0 + j, 1, 1);
      }));
      for (const ex of [3, 6]) {
        const x = x0 + ex + p.gx;
        g.fillStyle = p.eye === 'off' ? C.off : C.eye;
        if (p.eye === 'wide') g.fillRect(x - (ex === 3 ? 1 : 0), ey, 2, 2);
        else if (p.eye === 'shut' || p.eye === 'off') g.fillRect(x, ey + 1, 1, 1);
        else if (p.eye === 'happy') {
          if (p.partyGlint) { g.fillStyle = C.eyeHi; g.fillRect(x, ey, 1, 1); g.fillStyle = C.eye; g.fillRect(x + (ex === 3 ? -1 : 1), ey + 1, 1, 1); }
          else g.fillRect(x, ey, 1, 1);
        } else g.fillRect(x, ey, 1, 2);
      }
    }
    hand(x, y) {
      const { g } = this;
      g.fillStyle = C.rim; g.fillRect(x + 1, y, 3, 5); g.fillRect(x, y + 1, 5, 3);
      g.fillStyle = C.body; g.fillRect(x + 1, y + 1, 3, 3);
      g.fillStyle = C.hi; g.fillRect(x + 1, y + 1, 2, 1); g.fillRect(x + 1, y + 2, 1, 1);
    }
    stamp({ map, pal, x, y, cell }) {
      const k = cell ? 1 : U, ox = CX + Math.round(x * k), oy = GY - Math.round(y * k);
      map.forEach((r, j) => [...r].forEach((c, i) => { if (pal[c]) { this.g.fillStyle = pal[c]; this.g.fillRect(ox + i, oy + j, 1, 1); } }));
    }
    hit(cx, cy, pad) {
      const r = this.el.getBoundingClientRect(), s = r.width / COLS;
      if (!s) return false;
      const x = Math.floor((cx - r.left) / s), y = Math.floor((cy - r.top) / s);
      for (let b = y - pad; b <= y + pad; b += 1) for (let a = x - pad; a <= x + pad; a += 1) if (a >= 0 && b >= 0 && a < COLS && b < Math.min(ROWS, this.clip) && this.mask[b * COLS + a]) return true;
      return false;
    }
  }

  class Spot {
    constructor(kid, px = PX) {
      this.px = px;
      this.sprite = new Sprite(kid, px);
      this.host = document.createElement('div');
      this.host.className = 'mq-host';
      this.host.append(this.sprite.el);
    }
    put(layer, x, y) {
      if (this.host.parentNode !== layer) layer.append(this.host);
      const to = `translate(${Math.round(x / this.px) * this.px}px,${Math.round(y)}px)`;
      if (to !== this.to) this.host.style.transform = this.to = to;
    }
    show(v) { if (this.hidden === !v) return; this.hidden = !v; this.host.style.display = v ? '' : 'none'; }
  }

  /* ───── 值班 ───── */

  window.MeiqiuDuty = env => {
    const exp = { badge: true, crew: true, party: true, ...(env.exp || {}) };
    const unit = env.px ?? PX;
    const $ = q => document.querySelector(q), root = document.documentElement;
    const css = document.createElement('style');
    const talkL = Math.round(15 * unit), talkB = Math.round(8 * unit);
    css.textContent = `.mq-page{position:absolute;left:0;top:0;width:0;height:0;z-index:29}.mq-host{position:absolute;left:0;top:0;width:0;height:0;pointer-events:none}html.mq-over,html.mq-over *{cursor:grab!important}html.mq-hold,html.mq-hold *{cursor:grabbing!important;user-select:none!important}html.mq-prop,html.mq-prop *{cursor:pointer!important}.mq-tip{position:fixed;left:0;top:0;z-index:85;pointer-events:none;padding:8px 12px;border-radius:9px;background:#141418;color:#fff;font-size:12px;line-height:1.5;white-space:nowrap;opacity:0;transition:opacity .12s}.mq-tip.show{opacity:1}.mq-talk{position:absolute;left:${talkL}px;bottom:${talkB}px;width:max-content;box-sizing:border-box;padding:8px 12px;background:#fff;color:${C.ink};font:500 14px/20px Inter,"PingFang SC","Noto Sans SC",system-ui,sans-serif;box-shadow:0 -${unit}px ${C.rim},0 ${unit}px ${C.rim},-${unit}px 0 ${C.rim},${unit}px 0 ${C.rim}}.mq-talk::before{content:"";position:absolute;left:-${unit}px;bottom:${unit * 2}px;width:${unit}px;height:${unit}px;background:#fff;box-shadow:-${unit}px 0 ${C.rim},0 ${unit}px #fff,-${unit}px ${unit}px #fff,-${unit * 2}px ${unit}px ${C.rim},-${unit}px ${unit * 2}px ${C.rim}}.mq-talk i{font-style:normal;visibility:hidden}`;
    document.head.append(css);
    const mk = (cls, to) => { const e = document.createElement('div'); e.className = cls; e.setAttribute('aria-hidden', 'true'); to.append(e); return e; };
    const layer = mk('mq-page', $('#toprow')?.parentElement ?? document.body), tip = mk('mq-tip', document.body), say = env.say ?? (() => {});
    const me = new Spot(false, unit);
    const stackKids = [new Spot(true, unit), new Spot(true, unit), new Spot(true, unit)];
    let S = { run: 0, wait: 0, host: false, low: '', online: true, fresh: '' }, page = '', seated = false, gone = false;
    let mode = 'idle', mt = 0, act = null, queue = [], look = { x: 0, y: 0 }, earBias = [0, 0], gaze = null, near = false, pull = null;
    let popped = false, fallY = 0, fallV = 0, falling = false, hoverLeftPaper = false;
    let quiet = 0, typed = 1e9, keys = 0, pokes = [], blinkIn = 2200, fidgetIn = 12_000, flash = 0, wave = 0, waveIn = 12_000, freshT = 0, bag = [], napAt = 0, rareIn = rnd(120_000, 200_000), rares = [];

    const setMode = m => { if (mode !== m) { mode = m; mt = 0; } };
    const play = (...names) => { const [a, ...rest] = names.map(n => (typeof n === 'string' ? { name: n, t: 0 } : { t: 0, ...n })); act = a; queue = rest; };
    const zoom = () => parseFloat(root.style.zoom) || 1;

    const bubble = document.createElement('div');
    bubble.className = 'mq-talk';
    function talk(t) {
      if (!t) { bubble.remove(); return; }
      if (!bubble.isConnected) me.host.append(bubble);
      const key = t.join('|');
      if (key !== bubble.dataset.key) { bubble.dataset.key = key; const rest = document.createElement('i'); rest.textContent = t[0].slice(t[1].length); bubble.replaceChildren(t[1], rest); }
      bubble.style.maxWidth = `${Math.floor((innerWidth / zoom() - me.host.getBoundingClientRect().left / zoom() - 92) / 4) * 4}px`;
    }

    function seat() {
      const r = (page === 'home' ? $('#compBox') : page === 'report' ? $('#s4live')?.firstElementChild : null)?.getBoundingClientRect();
      if (!r?.width) return null;
      const z = zoom(), o = layer.getBoundingClientRect();
      return { x: (r.right - o.left) / z - { home: Math.round(23 * unit), report: Math.round(20 * unit) }[page], y: (r.top - o.top) / z, left: (r.left - o.left) / z };
    }
    function headroom(atPos, x) {
      const e = page === 'home' && $('.hero-sub');
      if (!e) return 99;
      const g = document.createRange(), z = zoom(), o = layer.getBoundingClientRect();
      g.selectNodeContents(e);
      const r = g.getBoundingClientRect();
      return x > (r.left - o.left) / z - 24 && x < (r.right - o.left) / z + 24 ? atPos.y - (r.bottom - o.top) / z : 99;
    }

    const line = () => {
      if (S.ready === false) return '没读到工作台的状态';
      if (!S.online) return 'T3 Code 没在运行，看不到新消息';
      return [S.wait && `${S.wait} 件等你定`, S.fresh && (S.fresh === 'ok' ? '有一份做成了的报告没看' : '有一份停下来的报告没看'), S.run && `${S.run} 件进行中`, S.host && '夜班在跑', S.low].filter(Boolean).join('，') || '没有在做的，也没有等你的';
    };
    const bothHeld = () => !!(S.wait && S.fresh);
    const held = () => { const l = [S.wait && 'wait', S.fresh && 'report'].filter(Boolean); return l.length < 2 ? l[0] : 'both'; };
    const offDuty = () => page === 'home' && S.ready !== false && S.online && !S.run && !S.host && !held();
    const CALM = 1.4;
    const perform = a => play(...(S.low ? ['rise', a] : [a]).map(x => ({ ...(typeof x === 'string' ? { name: x } : x), up: true, slow: CALM })));
    const SAY = { heart: '冒个桃心', laugh: '笑', hello: '跟你招手', wink: '抛个媚眼', hum: '哼歌', love: '桃心眼', hide: '躲起来又冒出来', stretch: '伸懒腰', bubble: '吹像素方泡泡', egg: '变回一颗蛋', talk: '说要进化', eared: '偷偷变成大耳朵怪', stack: '分裂成三只叠罗汉' };
    function daily(name) {
      if (!bag.length) bag = [...DAILY].sort(() => Math.random() - 0.5);
      const k = name ?? bag.pop();
      perform(k);
      say(SAY[k], '没事的时候，隔半分钟左右一个');
    }

    const rare = () => ACTS[act?.name]?.out, rush = () => { act.t = Math.max(act.t, rare()); };
    function special(name) {
      if (!rares.length) rares = [...RARE].sort(() => Math.random() - 0.5);
      const k = name ?? rares.pop();
      rareIn = rnd(300_000, 540_000);
      perform({ name: k, kind: Math.floor(Math.random() * 4) });
      say(SAY[k], '没事的时候，隔几分钟一个');
    }

    function dress(pose) {
      if (pull) {
        if (popped) {
          const flail = flip(mt, 110);
          return { sink: 0, clip: 99, sy: 1.06, sx: 0.94, lean: clamp(pull.lean / 2, -4, 4), gx: 0, eye: 'wide', pawL: { x: -4, y: flail ? 8 : 3 }, pawR: { x: 4, y: flail ? 3 : 8 } };
        }
        return { sy: pull.sy, lean: pull.lean, sx: 1 / Math.sqrt(pull.sy), gx: 0, eye: 'wide', pawL: null, pawR: null };
      }
      if (falling) return { sink: 4, clip: 99, sy: 1.18, sx: 0.88, eye: 'wide', pawL: { x: -3, y: 9 }, pawR: { x: 3, y: 9 } };
      if (act && (rare() || /enter|duck|unfold|sulk/.test(act.name))) return {};
      const props = [], o = { props }, calm = !act || act.name === 'blink', free = mode === 'idle', t = mt;

      // 情境 1：未连接 → 灭眼 + 插头 + 周期眯眼伸手戳插头冒小火花
      if (!S.online) {
        const cycle = t % 6200;
        let plugShift = 0;
        if (calm && free && !still() && cycle >= 2200 && cycle < 4000) {
          const k = cycle - 2200;
          if (k < 420) Object.assign(o, { eye: 'half', gx: -1, dy: 0, pawL: { x: -4, y: 1 } });
          else if (k < 840) Object.assign(o, { eye: 'half', gx: -1, dy: 0, pawL: { x: -11, y: 2 } });
          else if (k < 1200) { plugShift = 1; props.push(P.spark(k < 1020 ? 0 : 1)); Object.assign(o, { eye: 'wide', gx: -1, dy: 0, pawL: { x: -14, y: 2 } }); }
          else Object.assign(o, { eye: 'off', dy: -1, gx: 0, pawL: { x: -3, y: 0 } });
        } else if (calm) {
          Object.assign(o, { eye: 'off', dy: 0, gx: 0, gy: 0 });
        }
        props.unshift(P.plug(plugShift));
        return o;
      }

      if (S.run) {
        props.push(P.laptop(S.run, flash > 0 || still() || flip(t, 700), t, flash > 0 || still()));
        if (calm && free) { const k = Math.floor(t / 180) % 14; o.pawL = { x: -4, y: k < 8 && !still() ? (k % 2) * 2 : 0 }; if (Math.floor(t / 1000) % 9 < 6 && !near) { o.gx = -1; o.gy = 1; } }
      }

      // 情境 2：待定 + 新报告同在 → 右侧插待定旗 + 左手递做成的报告（不再机械轮换）
      const h = held(), wv = wave > 0 && !still() ? flip(t, 160) * 2 : 0;
      if (h === 'both') {
        const ok = S.fresh === 'ok';
        const offering = hoverLeftPaper || (!still() && (t % 5600) >= 2000 && (t % 5600) < 3800);
        const lift = offering ? 2 : 0;
        o.badge = '';
        props.push(P.flag(S.wait, 18 + (wv ? 1 : 0)));
        props.push(P.paper(ok, 17 + lift, -16, true));
        if (act?.name !== 'cheer') o.pawL = { x: -4, y: 9 + lift };
        if (calm && free) {
          o.lean = offering ? -1 : 0;
          if ((pose.eye ?? 'open') === 'open') { o.eye = ok ? (offering ? 'happy' : 'open') : 'sad'; if (!ok) o.ears = [-30, -30]; }
        }
      } else if (h) {
        const ok = S.fresh === 'ok';
        o.badge = '';
        props.push(h === 'wait' ? P.sign(S.wait, 27 + wv) : P.paper(ok, 24 + wv));
        if (act?.name !== 'cheer') o.pawR = h === 'wait' ? { x: 6, y: 9 + wv } : { x: 4, y: 10 + wv };
        if (calm && free && h === 'report' && (pose.eye ?? 'open') === 'open') { o.eye = ok ? 'happy' : 'sad'; if (!ok) o.ears = [-30, -30]; }
      }

      // 情境 3：夜班托管 → 紧贴头顶小睡帽 + 无光晕暖芯台灯 + 偶尔打盹再惊醒
      if (S.host) {
        const nCycle = t % 8400;
        const dozing = calm && free && !still() && !S.run && !h && nCycle >= 2800 && nCycle < 5800;
        const startled = calm && free && !still() && !S.run && !h && nCycle >= 5800 && nCycle < 6600;
        props.push(P.moon(), P.nightcap(dozing ? 1 : 0));
        if (dozing) { props.push(...P.zzz(nCycle - 2800)); Object.assign(o, { eye: 'sleep', dy: -1, gx: 0 }); }
        else if (startled) Object.assign(o, { eye: 'wide', dy: at(nCycle - 5800, [[120, 3], [160, 1], [520, 0]]), gx: -1, ears: [8, 8] });
        else if (calm && free && !still() && !o.gx && !near) o.gx = [0, -1, 0, 1][Math.floor(t / 1600) % 4];
      }

      // 情境 4：额度见底 → 融化成黑泥饼 + 没电电池稳稳居于头顶正上方
      if (S.low && !act?.up) {
        const puff = !still() && (t % 3400) > 2200 && (t % 3400) < 2800;
        Object.assign(o, { badge: '', ...MELT_FORM(puff) });
        props.push(P.battery(still() || flip(t, 1300), puff));
      }

      // 真实时段陪伴（仅在传入 env.ambient / env.timeSlot 且完全空闲时生效，不干扰默认待机逐格测试）
      if (env.ambient && offDuty() && !S.low && calm && free) {
        const slot = typeof env.timeSlot === 'function' ? env.timeSlot() : (() => { const hr = new Date().getHours(); return hr >= 6 && hr < 12 ? 'morning' : hr >= 22 || hr < 6 ? 'night' : 'afternoon'; })();
        if (slot === 'morning') props.push(P.mugWarm(still() ? 0 : Math.floor(t / 420) % 3));
        else if (slot === 'afternoon') props.push(P.mugBlue());
        else props.push(P.moonLamp(!still() && flip(t, 1400)));
      }
      return o;
    }

    function renderStack(atPos, stackT) {
      if (stackT < 3680) {
        const amp = stackT < 1400 ? 1 : stackT < 2800 ? 2 : 3;
        const w = [0, 1, 0, -1][Math.floor(stackT / 260) % 4] * amp;
        stackKids[0].show(true); stackKids[0].put(layer, atPos.x, atPos.y); stackKids[0].sprite.draw({ dy: 0, gx: 0, eye: amp >= 2 ? 'shut' : 'open' });
        stackKids[1].show(true); stackKids[1].put(layer, atPos.x + w * 2, atPos.y - 32); stackKids[1].sprite.draw({ dy: 0, gx: Math.sign(w), eye: amp >= 3 ? 'wide' : 'open' });
        stackKids[2].show(true); stackKids[2].put(layer, atPos.x + w * 5, atPos.y - 64); stackKids[2].sprite.draw({ dy: 0, gx: Math.sign(w), eye: 'wide' });
      } else {
        const k = stackT - 3680;
        const fall = Math.min(1, k / 500), back = k > 820 ? Math.min(1, (k - 820) / 480) : 0;
        const spread = (1 - back) * 52 * fall;
        const hMid = Math.round(32 * Math.max(0, 1 - fall * fall) / PX) * PX;
        const hTop = Math.round(64 * Math.max(0, 1 - fall * fall) / PX) * PX;
        stackKids[0].show(true); stackKids[0].put(layer, atPos.x, atPos.y); stackKids[0].sprite.draw({ dy: 0, gx: 0, eye: 'wide' });
        stackKids[1].show(true); stackKids[1].put(layer, atPos.x - spread, atPos.y - hMid); stackKids[1].sprite.draw({ dy: back > 0 ? flip(k, 120) : 0, gx: back > 0 ? 1 : -1, eye: 'wide' });
        stackKids[2].show(true); stackKids[2].put(layer, atPos.x + spread, atPos.y - hTop); stackKids[2].sprite.draw({ dy: back > 0 ? flip(k, 120) : 0, gx: back > 0 ? -1 : 1, eye: 'wide' });
      }
    }

    function tickMe(dt, s) {
      mt += dt;
      const run = a => (still() ? ACTS[a.name].still : ACTS[a.name].f(a.t, a));
      rareIn -= dt;
      if (falling) {
        fallV += 1.9 * (dt / 83);
        fallY -= fallV * 4;
        if (fallY <= 0) { falling = false; fallY = 0; play('boing'); env.onRipple?.(); say('砸回框沿弹两下', '果冻弹性回稳'); }
      }
      if (act) {
        const prevT = act.t;
        act.t += dt / (act.slow ?? 1);
        if (act.name === 'hop' && prevT < 415 && act.t >= 415) env.onRipple?.();
        if (rare() && !offDuty()) rush();
        const ms = ACTS[act.name].ms;
        if (act.t >= (still() ? Math.min(900, ms) : ms)) { const { end } = act; let next = queue.shift(); if (next?.up && !offDuty()) next = null; act = next ?? (S.low && act.up && act.name !== 'flop' ? { name: 'flop', t: 0, up: true, slow: CALM } : null); end?.(); }
      }
      let pose = { sink: 8, clip: GY, pawL: {}, pawR: {}, ...run({ name: mode, t: mt }), ...(act ? run(act) : {}) };
      if (pose.hiddenMe && s) {
        me.show(false);
        renderStack(s, pose.stackT || 0);
        return;
      } else {
        stackKids.forEach(k => k.show(false));
      }
      if (gaze) { gaze.ms -= dt; if (gaze.ms <= 0) gaze = null; }
      if (!act && mode === 'idle') {
        const g = gaze ?? look;
        pose.gx = g.x; pose.gy = g.y;
        if (g.x < 0 && g.y > 0 && pose.pawL && !pose.pawL.x && !pose.pawL.y) pose.pawL = { x: -1 };
        if (near) pose.ears = [7, 7];
        else if (earBias[0] || earBias[1]) pose.ears = earBias;
      }
      const { props = [], ...more } = dress(pose);
      pose = { ...pose, ...more, props: [...(pose.props ?? []), ...props] };
      if (pose.badge && !still()) pose.props.push(P.badge(pose.badge, exp.badge));
      delete pose.badge;
      if (!still() && !act && !pull && !falling) {
        blinkIn -= dt;
        fidgetIn -= dt;
        if (blinkIn < 0) { blinkIn = rnd(2400, 5400); if ((pose.eye ?? 'open') === 'open' && !pose.form) play('blink'); }
        else if (fidgetIn < 0 && mode === 'idle') {
          const off = offDuty();
          fidgetIn = off ? rnd(24_000, 42_000) : rnd(12_000, 24_000);
          if (off && !env.draft?.()) { if (rareIn < 0 && !tour && !kids.length && !gone) special(); else daily(); }
          else if (!near && !gaze && !pose.form) play(pick(['glanceL', 'twitch', 'wink2']));
        }
      }
      talk(pose.talk);
      delete pose.talk;
      if (!me.hidden) me.sprite.draw(pose);
    }

    /* ───── 彩蛋：一窝小的（三家性格化小煤球：Claude 思考 / Codex 疾跑 / Antigravity 反重力浮空） ───── */

    let kids = [], want = null, popIn = 0, tour = null, tourIn = rnd(240_000, 360_000);
    const zone = atPos => { const right = atPos.x - (S.run || !S.online ? 124 : 72); return { left: Math.max(atPos.left + 30, right - 236), right }; };
    function stroll(atPos, busy, dt) {
      const ok = page === 'home' && S.ready !== false && S.online && !still() && !busy && !gone;
      if (!tour) {
        tourIn -= dt;
        if (!ok || tourIn > 0 || kids.length || act || env.draft?.()) return null;
        const z = zone(atPos);
        tour = { to: Math.round(rnd(atPos.left + 30, Math.max(atPos.left + 31, z.right - 320))), rest: 0 };
        say('几个 agent 出来走走', '首页上隔几分钟一次');
      }
      if (!ok || env.draft?.()) tour.back = true;
      if (kids.length === 3 && kids.every(k => k.there)) { tour.rest += dt; if (tour.rest > 3200) tour.back = true; }
      if (tour.back && !kids.length) { tour = null; tourIn = rnd(600_000, 960_000); return null; }
      return tour.back ? null : { n: 3, tour: true };
    }
    function litter(atPos, dt) {
      const real = S.online && !gone ? env.litter?.() : null, w = real ?? stroll(atPos, false, dt), n = w?.n ?? 0, live = kids.filter(k => !k.leave), z = zone(atPos), f = dt / 83;
      if (real && tour) { tour = null; tourIn = rnd(600_000, 960_000); }
      want = w;
      popIn -= dt;
      if (live.length < n && popIn <= 0 && act?.name !== 'enter' && act?.name !== 'unfold') {
        const no = [0, 1, 2].find(i => !live.some(q => q.no === i)) ?? 0;
        const crewList = exp.crew ? CREW_B : CREW;
        const k = { spot: new Spot(true, unit), no, color: BLOCKS[no], who: w.tour ? crewList[no] : null, x: atPos.x - 16, h: 28, vx: rnd(-19, -16), vy: 4, dir: -1, load: false, step: 0, scare: 0, think: 0, hopIn: w?.party && exp.party ? 400 + no * 260 : rnd(2400, 5200), wait: 0 };
        if (still()) Object.assign(k, { x: z.right - no * 56, h: 0, vx: 0, vy: 0 });
        kids.push(k);
        popIn = w.tour ? 900 : 280;
        if (!act && mode !== 'doze') play('squash');
        if (!w.tour && live.length + 1 === n) say('大的吐出一窝小的', w.text);
      }
      live.filter((k, i) => i >= n || !!k.who !== !!w?.tour).forEach(k => { k.leave = true; if (!k.who) say('小的蹦回大的身体里', '那条工作流不用它们了'); });
      kids = kids.filter(k => {
        const room = headroom(atPos, k.x), slot = w?.tour ? tour.to + k.no * 54 : z.right - k.no * 56, idle = !w?.busy;
        k.scare -= dt;
        let moving = false;
        if (k.h > 0 || k.vy > 0) { k.vy -= 1.7 * f; k.h = Math.max(0, k.h + k.vy * f * 2); k.x += k.vx * f; if (!k.h) { if (k.vx) k.wait = k.no * 900; k.vx = 0; k.vy = 0; } if (k.vx === 0) k.h = Math.min(k.h, Math.max(0, room - 46)); }
        if (still()) { if (k.leave) { k.spot.host.remove(); return false; } k.x = slot; }
        else if (k.leave) {
          const d = atPos.x - 20 - k.x, v = k.who && page === 'home' && !env.draft?.() ? 3.2 : 15;
          k.x += Math.sign(d) * Math.min(Math.abs(d), v * f);
          k.dir = 1; moving = true;
          if (Math.abs(d) < 70 && k.h <= 0 && !k.up) { k.up = true; k.vy = 8; k.h = 0.1; }
          if (Math.abs(d) < 8) { k.spot.host.remove(); if (!act && mode !== 'doze') play('squash'); return false; }
        } else if (!k.vx) {
          k.wait -= dt;
          if (k.think > 0) k.think -= dt;
          const left = w?.tour ? atPos.left + 30 : z.left, run = k.scare > 0;
          // 性格化步速：Codex(no=1) 最快，夜班整体放慢垫脚走
          const roleSpeed = k.no === 1 ? 6.6 : k.no === 2 ? 4.6 : 4.2;
          const baseV = w?.tour ? 3.2 : S.low ? 2 : S.host ? 2.8 : roleSpeed;
          const v = (k.wait > 0 || k.think > 0) && !run && !idle ? 0 : baseV * (run ? 2.6 : 1) * f;
          const go = idle && !run ? slot : k.dir > 0 ? z.right : left, d = go - k.x;
          if (!v) { /* 思考或歇着 */ }
          else if (Math.abs(d) > v) {
            k.x += Math.sign(d) * v; k.dir = Math.sign(d); moving = true;
            // Claude(no=0) 在中段偶尔停步思考冒 "..."
            if (k.no === 0 && !w?.tour && !idle && k.load && Math.abs(k.x - (z.left + z.right) / 2) < 6 && Math.random() < 0.08) k.think = 1200;
          } else if (!idle || run) {
            k.x = go; if (k.dir > 0 && k.load) flash = 500; k.load = k.dir < 0; k.dir = -k.dir; k.wait = k.no === 1 ? 160 : 280;
          } else { k.x = slot; k.there = true; }
          if (idle && !moving) {
            k.load = false; k.hopIn -= dt;
            if (k.hopIn < 0) {
              k.hopIn = w?.party && exp.party ? 1100 + k.no * 180 : rnd(2400, 5200);
              if (room > 90) { k.vy = 5; k.h = 0.1; } else k.dir = -k.dir;
            }
          }
        }
        if (moving) k.step += f * (k.no === 1 ? 0.8 : 0.6);
        // Antigravity(no=2) 具备反重力浮空特性（带极淡地影）
        const antiG = k.no === 2 && !still() && room > 64;
        const up = antiG ? 2 + flip(mt, 420) : moving && room > 60 ? Math.floor(k.step) % 2 : 0;
        const crewY = (exp.crew ? 14.7 : 13.4) + up * 1.34;
        const props = [];
        if (k.who) props.push({ x: -2, y: crewY, top: true, pal: k.who.pal, map: k.who.map });
        else if (k.load && !idle) props.push(P.block(k.color, 13.4 + up * 1.34));
        if (k.think > 0) props.push(P.dots(Math.min(3, 1 + Math.floor((1200 - k.think) / 360)), -2, 14 + up));
        k.spot.put(layer, k.x, atPos.y - Math.round(k.h / PX) * PX);
        k.spot.sprite.draw({ dy: up, gx: moving || k.who ? k.dir : 1, eye: !S.online ? 'off' : k.scare > 0 || k.h > 4 ? 'wide' : w?.party ? 'happy' : 'open', partyGlint: !!(w?.party && exp.party), shadow: antiG, props: props.length ? props : null });
        return true;
      });
    }

    /* ───── 主循环 ───── */

    let last = performance.now(), timer = 0;
    function tick() {
      clearTimeout(timer);
      if (document.hidden) return;
      const now = performance.now(), dt = clamp(now - last, 0, 200);
      last = now;
      const next = env.status(), p = env.page();
      for (const k of Object.keys(S)) if (next[k] !== S[k]) { const up = next[k] > S[k]; if (page) { wave = 900; if (k === 'fresh' && next.fresh) freshT = 6000; say(null, { run: '进行中的件数变了', wait: '等你定的件数变了', host: '夜班开关变了', low: '额度余量变了', online: 'T3 连线变了', fresh: next.fresh ? '出了新报告' : '报告看过了' }[k]); if (!act && mode === 'idle') play(k === 'wait' && up ? 'wow' : 'nod'); } }
      S = { ...S, ...next };
      if (me.host.dataset.say !== line()) me.host.dataset.say = line();
      if (p !== page) { page = p; gone = false; seated = false; }
      const s = seat();
      if (!me.hidden && (!s || gone)) { touch.prop = touch.down = null; root.classList.remove('mq-over', 'mq-hold', 'mq-prop'); hint(null, ''); }
      me.show(!!s && !gone && !act?.hiddenMe);
      if (s) {
        if (!seated) { seated = true; pull = null; popped = false; falling = false; touch.down = null; setMode('idle'); kids.forEach(k => k.spot.host.remove()); kids = []; popIn = 500; if (act?.name !== 'enter' && act?.name !== 'unfold') play('enter'); }
        const px = popped && pull ? s.x + (pull.dx || 0) : s.x;
        const py = popped && pull ? s.y - Math.max(24, pull.lift - 12) : falling ? s.y - Math.round(fallY / PX) * PX : s.y;
        me.put(layer, px, py);
        litter(s, dt);
      } else if (kids.length) { kids.forEach(k => k.spot.host.remove()); kids = []; }
      quiet += dt; typed += dt; freshT -= dt; flash -= dt; wave -= dt; waveIn -= dt;
      if (waveIn < 0) { waveIn = S.wait ? 20_000 : 30_000; wave = 640; }
      if (touch.pet > 0) { touch.pet -= dt; if (touch.pet <= 0) { touch.path = touch.turns = 0; if (mode === 'purr') setMode('idle'); } }
      if (quiet > 90_000 && mode === 'idle' && !act) { nap(); say('打哈欠，睡着了', '90 秒没人动'); }
      if (mode === 'doze' && mt > napAt && offDuty()) { setMode('idle'); quiet = 0; perform('stretch'); say('睡醒了，伸个懒腰', '打盹一分钟左右'); }
      if (typed > 4000 && typed - dt <= 4000 && env.draft?.()) { play('tilt'); say('歪头等你写完', '写到一半停了 4 秒'); }
      tickMe(dt, s);
      env.frame?.(me.hidden ? null : me.host);
      timer = setTimeout(tick, still() ? 250 : 83);
    }

    /* ───── 手碰它（拔萝卜悬空回弹 + 摸头融化 + 听声动耳） ───── */

    const touch = { prop: null, down: null, x: null, path: 0, turns: 0, dir: 0, pet: 0 }, yields = t => t.closest?.('button,a,input,textarea,[role=button],[role=radio],.pop,.toprow.scrolled');
    const wake = () => { if (mode === 'doze') { setMode('idle'); play('startle'); say('惊醒', '你回来了'); } quiet = 0; };
    function propAt(e) {
      if (me.hidden || !S.online || pull) return '';
      // 按当前实际缩放 unit（默认 4px，工作台 3px）换算成画布格坐标，保证可见道具与热区严格重合
      const r = me.host.getBoundingClientRect(), s = unit * zoom(), x = (e.clientX - r.left) / s, y = (r.top - e.clientY) / s;
      if (bothHeld()) {
        if (x >= 9 && x <= 20 && y >= 8 && y <= 20) return 'wait';
        if (x >= -17 && x <= -7 && y >= 7 && y <= 20) return 'report';
      } else if (x >= 7 && x <= 18 && y >= 8 && y <= 22 && held()) return held();
      if (x >= -23 && x <= -10 && y >= -1 && y <= 8 && S.run) return 'run';
      return '';
    }
    const onMe = e => !me.hidden && me.sprite.hit(e.clientX, e.clientY, 0), kidAt = e => kids.find(k => k.spot.sprite.hit(e.clientX, e.clientY, 2));
    function hint(e, text) {
      tip.classList.toggle('show', !!text);
      if (!text) return;
      tip.textContent = text;
      const z = zoom();
      tip.style.transform = `translate(${Math.round(Math.min(innerWidth / z - tip.offsetWidth - 20, e.clientX / z + 14))}px,${Math.round(Math.max(4, e.clientY / z - 46))}px)`;
    }
    function poke() {
      if (rare()) { rush(); say('被你发现了，赶紧变回来', '点它'); return; }
      const now = performance.now();
      pokes = [...pokes.filter(t => now - t < 2600), now];
      if (pokes.length >= 4) { pokes = []; play('huff', 'sulk'); say('烦了，躲下去', '连戳 4 下'); return; }
      play('squash', pick(['hop', 'laugh', 'love', 'wink']));
      say('被戳了一下', '点它');
    }
    addEventListener('pointermove', e => {
      const d = touch.down, fast = touch.at && Math.abs(e.clientX - touch.x) / Math.max(8, e.timeStamp - touch.at) > 1.4;
      wake();
      if (d) {
        const z = zoom(), lift = (d.y - e.clientY) / z, dx = (e.clientX - d.x) / z;
        if (!d.drag && Math.hypot(dx, lift) > 7) { d.drag = true; act = null; setMode('pulled'); say('被你拎着拉长', '按住往上拖'); }
        if (d.drag) {
          if (!popped && lift > 52) { popped = true; say('啵！被拔出框沿了！', '松手看果冻回弹'); }
          pull = { sy: clamp(1 + lift / 90, 0.7, 1.5), lean: clamp(dx / 7, -8, 8), lift: clamp(lift, 0, 92), dx: clamp(dx, -64, 64) };
        }
        return;
      }
      const r = me.host.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top + 30, far = Math.hypot(dx, dy), on = onMe(e), prop = propAt(e), kid = kidAt(e), free = !yields(e.target);
      near = far < 120;
      hoverLeftPaper = bothHeld() && prop === 'report';
      look = far > 520 ? { x: 0, y: 0 } : { x: Math.abs(dx) < 26 ? 0 : Math.sign(dx), y: dy < -40 ? -1 : dy > 40 ? 1 : 0 };
      earBias = far > 260 || near ? [0, 0] : dx < -24 ? [8, -3] : dx > 24 ? [-3, 8] : [0, 0];
      if (on && touch.x !== null) {
        const mx = e.clientX - touch.x;
        touch.path += Math.abs(mx);
        if (mx && Math.sign(mx) !== touch.dir) { touch.turns += 1; touch.dir = Math.sign(mx); }
        if (touch.path > 70 && touch.turns >= 2) { touch.pet = 750; if (mode !== 'purr') { act = null; setMode('purr'); say('眯眼蹭手（多摸一会儿会融化）', '鼠标在它头上来回摸'); } }
      } else touch.path = touch.turns = 0;
      if (fast) for (const k of kids) { const b = k.spot.host.getBoundingClientRect(); if (Math.abs(b.left - e.clientX) < 50 && Math.abs(b.top - 18 - e.clientY) < 40 && k.scare <= 0) { k.scare = 1100; k.dir = Math.sign(b.left - e.clientX) || 1; say('小的吓跑了', '鼠标从它们头上快速划过'); } }
      touch.x = e.clientX; touch.at = e.timeStamp;
      root.classList.toggle('mq-prop', free && !!prop);
      root.classList.toggle('mq-over', free && !prop && on);
      hint(e, !free ? '' : prop === 'wait' ? '看等你定的事' : prop === 'report' ? '打开这份报告' : prop === 'run' ? '看正在做的' : kid ? (kid.who ? `${kid.who.name} 出来走走` : want?.text) : on && mode !== 'purr' ? line() : '');
    }, { passive: true });
    root.addEventListener('pointerleave', () => { near = false; hoverLeftPaper = false; look = { x: 0, y: 0 }; earBias = [0, 0]; hint(null, ''); });
    let eat = false;
    addEventListener('pointerdown', e => {
      eat = false;
      if (e.button || e.ctrlKey || yields(e.target)) return;
      const prop = propAt(e), kid = kidAt(e);
      if (!prop && !kid && !onMe(e)) return;
      eat = true; e.preventDefault(); hint(null, '');
      if (prop) { touch.prop = { prop, x: e.clientX, y: e.clientY }; return; }
      env.touched?.();
      if (kid) { kid.vy = 5; kid.h = 0.1; kid.scare = 500; return; }
      touch.down = { x: e.clientX, y: e.clientY };
      root.classList.add('mq-hold');
    }, true);
    addEventListener('mousedown', e => { if (eat) e.preventDefault(); }, true);
    addEventListener('click', e => { if (eat && e.detail) { eat = false; e.preventDefault(); e.stopPropagation(); } }, true);
    const letGo = () => {
      const d = touch.down;
      touch.down = null;
      root.classList.remove('mq-hold');
      if (!d) return;
      if (!d.drag) { poke(); return; }
      if (popped && pull) {
        falling = true; fallY = Math.max(24, pull.lift - 14); fallV = 0; popped = false; pull = null;
        setMode('idle');
        say('自由落体砸回框沿！', '松手');
        return;
      }
      pull = null; popped = false; setMode('idle'); play('boing'); say('弹回去', '松手');
    };
    addEventListener('pointerup', e => {
      const p = touch.prop; touch.prop = null;
      if (p && propAt(e) === p.prop && Math.hypot(e.clientX - p.x, e.clientY - p.y) <= 7) setTimeout(() => env.open?.(p.prop));
      letGo();
      root.classList.toggle('mq-over', !yields(e.target) && onMe(e));
    }, true);
    addEventListener('pointercancel', () => { eat = false; touch.prop = null; letGo(); root.classList.remove('mq-over', 'mq-prop'); }, true);

    /* ───── 页面报来的事 ───── */

    const nap = () => { napAt = rnd(45_000, 75_000); play({ name: 'yawn', end: () => setMode('doze') }); };
    const ON = {
      focus: () => { play('nod'); look = { x: -1, y: 1 }; say('低头看你要写什么', '点进输入框'); },
      type: o => { typed = 0; if (o.big) { play('wow'); say('这么多！', '一次贴进来 80 字以上'); } else if (!act || /drum|blink|nod/.test(act.name)) { keys += 1; play({ name: 'drum', n: keys, gx: o.gx }); say('跟着你敲，眼睛追着光标', '每敲一个字'); } },
      clear: () => { play('shake'); say('咦，没了', '把写的全删掉'); },
      empty: () => { play('shake', 'tilt'); say('摇头：还没写呢', '没写就按发送'); },
      pick: () => { play('hop'); say('就这条！', '点了一条推荐'); },
      submit: () => { play({ name: 'duck', end: () => { gone = true; } }); say('双手顶着任务方块钻下去搬家', '按了发送'); },
      done: () => { freshT = 6000; play('unfold', 'cheer'); say('顶着方块冒头闪白展开报告欢呼', '打开一份做成了的报告'); },
      fail: () => { freshT = 6000; play('enter', 'droop'); say('耳朵耷拉下来', '打开一份没做成的报告'); },
      decided: () => { play('hop'); say('跳一下：少了一件', '你定完一件'); },
      reject: () => { play('shake'); say('审查退回，小煤球回去返修', '审查未通过'); },
      gaze: o => { if (mode === 'idle') gaze = { x: Math.sign(Math.round(o.x * 2)), y: 1, ms: 260 }; },
      sleep: () => { nap(); say('打哈欠，睡着了', '90 秒没人动'); },
    };
    const event = (k, o = {}) => { if (k !== 'gaze') { quiet = 0; if (mode === 'doze') setMode('idle'); } if (rare() && /^(focus|type|clear)$/.test(k)) { if (k === 'type') typed = 0; rush(); return; } ON[k]?.(o); };
    document.addEventListener('visibilitychange', () => { last = performance.now(); if (document.hidden) hint(null, ''); else tick(); });
    tick();
    return { event, line, get kids() { return kids.filter(k => !k.leave).length; }, get state() { return { page, mode, act: act?.name ?? '', held: held() ?? '', pull, hidden: me.hidden, S }; }, host: me.host, poke, hold: p => { pull = p; setMode(p ? 'pulled' : 'idle'); if (!p) play('boing'); }, stroke: on => { act = null; setMode(on ? 'purr' : 'idle'); }, daily, special, tour: () => { if (!tour) tourIn = 0; }, scatter: () => kids.forEach(k => { k.scare = 1300; k.dir = pick([-1, 1]); }) };
  };
  Object.assign(window.MeiqiuDuty, { Sprite, ACTS, DAILY, RARE, PEEK_SIDE });
})();
