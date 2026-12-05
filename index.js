// 10일 챌린지 — 캐릭터 카드로 하루하루 진행하는 육성 챌린지를 돌리는 실리태번 미니게임 확장
// 숫자(능력치·체력·날짜)는 이 확장이 계산하고, 장면 글은 고른 AI가 쓴다. 실리 채팅에는 관여하지 않는다.

const MODULE = 'ten_day_challenge';
const OLD_MODULE = 'era_mode'; // 예전 이름 — 처음 한 번 옮겨 옴
const SLOTS = ['아침', '낮', '저녁', '밤'];
const SLOTS_EN = ['Morning', 'Afternoon', 'Evening', 'Night'];
const LOG_KEEP = 80;
const FREE_DELTA_CAP = 8;
const RESULT_TXT = { ok: '성공', crit: '대성공', refused: '거절' };
const RESULT_EN = { ok: 'Success', crit: 'Great success', refused: 'Refused' };

const DEFAULT_TRANS_PROMPT = `You are a professional literary translator. Translate the English novel scene the user sends into natural, fluent Korean novel prose.
- Keep {{char}}'s dialogue true to their personality and way of speaking.
- Transliterate proper nouns such as people's names into Hangul.
- Translate the title inside 【】 as well.
- Output only the translation: no explanations, notes or original text.`;
// 예전 기본값(한국어)이 저장돼 있으면 새 기본값으로 바꿈
const OLD_TRANS_PROMPT = `너는 소설 전문 번역가다. 사용자가 보내는 영어 소설 장면을 자연스러운 한국어 소설체로 번역한다.
- {{char}}의 대사는 성격과 말투가 살아나게 옮긴다.
- 사람 이름 같은 고유명사는 한글로 음역한다.
- 【】 안의 제목도 번역한다.
- 설명·주석·원문 없이 번역문만 출력한다.`;

// AI에 보내는 지시는 모두 영어. 출력 언어만 판 언어에 맞춘다.
const outLang = (lang) => (lang === 'en' ? 'English' : 'Korean');
const SECURITY_DECAY = 15;
const ESCAPE_FROM_DAY = 5; // 감금 모드: 이 날부터 탈출을 시도할 수 있음 (탈출 성공 = 무조건 배드 엔딩) // 감금 모드: 하루마다 방 보안이 떨어지는 양

const ctx = () => SillyTavern.getContext();

// ───────────────────────── 엔딩 보상 · 상점 ─────────────────────────
const ENDING_POINTS = { good: 20, normal: 10, bad: 5 };
const ENDING_KO = { good: '굿 엔딩', normal: '노말 엔딩', bad: '배드 엔딩' };
const WON_PER_POINT = 200; // 굿 4000 · 노말 2000 · 배드 1000원 (노말 7~8판이면 영구템 다 모임)
// 명령 종류: 상호작용 / 통제 / 스킨십 (버튼 칸에서 묶어서 보여줌)
const CATS = [['talk', '상호작용'], ['care', '돌보기'], ['together', '함께하기'], ['control', '통제'], ['touch', '스킨십']];
const CMD_CAT = {
    'Check the locks': 'control', 'Intimidate': 'control', '"No one is coming"': 'control', 'Stand guard at the door': 'control', 'Keep watch all night': 'control',
    'Search the room': 'control', 'Silent treatment': 'control', 'Leave them alone': 'control', 'Tie their hands': 'control', 'Untie their hands': 'control', 'Tie them up completely': 'control', 'Untie their legs': 'control', 'Gag them': 'control', 'Remove the gag': 'control',
    'Brush their hair': 'care', 'Bring a blanket': 'care', 'Bring a snack': 'care', 'Tidy up the room': 'care', 'Rub their sore wrists': 'care', 'Ask if they need anything': 'care',
    'Slam the wall': 'control', 'Grab by the collar': 'control', 'Slap them': 'control', 'Hit them': 'control',
    'Wash them': 'care', 'Tell them to wash up': 'care', 'Give them a change of clothes': 'care', 'Bring a meal': 'care', 'Tend to their wounds': 'care',
    'Pat their head': 'touch', 'Hold hands': 'touch', 'Hug': 'touch', 'Kiss': 'touch', 'Physical touch': 'touch',
};
function catOf(c) { return CATS.some(([k]) => k === c.cat) ? c.cat : (CMD_CAT[c.name] || 'talk'); }
function inToolRow(c) { return !!toolOf(c) || TOOL_UNDO.includes(c.name); }
// 고통 (감금 모드 상태값 0~100): 맞으면 쌓이고 밤마다 가라앉음. 높으면 공포·체념이 더 오름
const PAIN_OF = { 'Slap them': 20, 'Hit them': 35, 'Tie them up completely': 5 };
const PAIN_NIGHT = 15;
function painOf(g) { return g.board.mode === 'confine' ? clamp(Math.round(condOf(g).pain || 0), 0, 100) : 0; }
function painLevel(p) { return p < 10 ? '없음' : p < 30 ? '욱신거림' : p < 60 ? '아픔' : '극심함'; }
// ── 각인 (era식): 하루 동안 크게 흔들리면 밤에 새겨지고, 그 판이 끝날 때까지 남음. LV 0~3 ──
// 고통: 밤 직전 고통 · 굴복: 그날 오른 체념 · 반발: 그날 깎인 호감 + 오른 경계
const MARKS = {
    pain: { ko: '고통', at: [40, 65, 85] },
    submit: { ko: '굴복', at: [8, 12, 15] },
    hate: { ko: '반발', at: [10, 18, 26] },
};
const HATE_FORGIVE = 2; // 반발 각인 한 단계를 푸는 데 필요한 점수 (좋은 날 1 + 사과 1 + 선물 1)
function markOf(g, id) { return g.board.mode === 'confine' ? (g.marks?.[id] || 0) : 0; }
function marksText(g) { return Object.entries(MARKS).filter(([id]) => markOf(g, id)).map(([id, m]) => `${m.ko}${markOf(g, id)}${id === 'hate' && g.forgive ? ` (풀리는 중 ${g.forgive}/${HATE_FORGIVE})` : ''}`).join(' · '); }
function dayStartSnap(g) { if (!g.dayStart) g.dayStart = { ...g.values }; return g.dayStart; }
// 평정심 (감금 모드 상태값 0~100, 높을수록 잘 버팀): 겁주고 괴롭히면 깎이고, 잘 먹고 잘 잔 밤·달래기로 회복
const CALM_START = { defiant: 80, stoic: 85, normal: 65, timid: 45 };
function calmOf(g) {
    if (g.board.mode !== 'confine') return 100;
    const c = condOf(g);
    return Number.isFinite(c.calm) ? clamp(Math.round(c.calm), 0, 100) : (CALM_START[g.board.temper] ?? 65);
}
// 갇혀 지내는 날이 길어질수록 평정심이 회복될 수 있는 한계가 내려감: 1일 100 → 하루 −5 → 10일 55 (침대가 있으면 +10)
function calmCap(g) { return clamp(100 - 5 * ((g.day || 1) - 1) + (owns('bed') ? 10 : 0), 40, 100); }
function setCalm(g, v) { condOf(g).calm = clamp(Math.round(v), 0, calmCap(g)); }
// era의 의존도처럼: 호감이 -50 이하면 '공포에 기댐'(공포·체념이 잘 쌓이고 경계는 덜 오름), 50 이상이면 '마음에 기댐'(다정함이 잘 먹힘)
const AFF_TIER = 50;
function affTier(g) { if (g.board.mode !== 'confine' || !has(g, 'affection')) return 0; const v = val(g, 'affection'); return v <= -AFF_TIER ? -1 : v >= AFF_TIER ? 1 : 0; }
const AFF_TIER_KO = { '-1': '공포에 기댐', 0: '', 1: '마음에 기댐' };
function calmLevel(v) { return v <= 0 ? '탈진' : v < 30 ? '무너짐' : v < 60 ? '흔들림' : v < 80 ? '버팀' : '침착함'; }
const FEAR_MARK = 60; // 한 번이라도 이만큼 겁먹었으면 '겁주다 챙기기' 통로가 열림
// 반항적·침착한 캐릭터는 공포가 덜 오르므로 문턱을 낮춤
function scaredOnce(g) { return (g.fearMark || 0) >= FEAR_MARK - ({ defiant: 15, stoic: 10 }[g.board.temper] || 0); }
const HEART_WALL = 60; // 이 호감부터는 아이템 없이 잘 안 오름
const GOOD_AFF = 90; // 굿 엔딩에 필요한 호감 (감금 모드)
const GOOD_FAM = 20; // 굿 엔딩에 필요한 스킨십 익숙함
// 한 번 누를 때마다 AI를 부르므로, 클릭 수를 줄이려고 한 번의 무게를 2배로: 수치 변화·체력·배고픔·평정심·익숙함이 행동마다 2배
const STEP = 2;
const FEAR_EASE = 0.6; // 명령으로 공포·경계가 내려가는 폭
const PACE = 0.5 * STEP; // 명령 효과 전체 배율 (10일 밸런스)
const AFF_UP = 1.15; // 호감 오르는 폭 보너스 (미니게임 난이도)
const COST_MULT = 1; // 명령 기본 체력은 처음 정한 값 그대로
const FREE_COST = 10, GIFT_COST = 5;
const COST_VER = 3; // 3: 2배 했던 판을 원래 값으로 되돌림

// 실제로 드는 체력 = 기본 체력 + 관계에 따라 0~5
// 이 행동이 잘 먹히는 사이(반응 점수 +10 이상)면 그대로, 싫어할수록 더 듦 (점수 -50이면 +5)
function extraCost(score) { return clamp(Math.round((10 - score) / 12), 0, 5); }
// 관계에 따른 추가 체력은 캐릭터가 마음을 써야 하는 행동(상호작용·함께하기·스킨십)에만. 돌보기·통제는 기본값 그대로
function moodCost(cmd) { return !cmd.force && !cmd.item && ['talk', 'together', 'touch'].includes(catOf(cmd)); }
// 배고프면 드는 체력↑ — 단, 먹이는 행동에는 안 붙음
// 감금 모드: 다정한 행동은 체력이 덜(×0.8), 강압적인 행동은 더(×1.3) 듦 — 버티고 저항하느라 기운이 빠짐
const KIND_COST = 0.8, FORCE_COST = 1.3, REFUSED_COST = 1.2;
function costOf(g, cmd) {
    const tone = g?.board?.mode === 'confine' && !cmd.item ? (cmd.force ? FORCE_COST : isKind(cmd) ? KIND_COST : 1) : 1;
    const step = g?.board?.mode === 'confine' ? STEP : 1;
    return Math.round((cmd.cost + (moodCost(cmd) ? extraCost(reactScore(g, cmd)) : 0)) * step * tone * (cmd.cond?.feed || cmd.cond?.snack ? 1 : hungerMult(g)));
}
function freeCost(g) { return Math.round((FREE_COST + extraCost(commandOdds(g, { react: {}, require: {}, force: false }).score)) * (g?.board?.mode === 'confine' ? STEP : 1) * hungerMult(g)); } // 기본 10 + 관계에 따라 0~5 (확장이 알아서 깎음)
const CMD_VER = 15; // 기본 명령 목록 판 번호 (올리면 예전 판에 새 명령이 붙음)
// 코드는 원문 대신 SHA-256으로만 둠
const ADMIN_HASH = 'c775e7b757ede630cd0aa1113bd102661ab38829ca52a6422ab782862f268646'; // 테스트용 관리자 모드 (숨김: [😎] 칸에 입력)
const SPICY_HASH = 'd2bb4234a35de024aa39ba2826d980dd9f2b0efb91ff978264ddf699aeaff68d'; // 폭력·스킨십 버튼 열기
// 휴대폰으로 http://(내부 IP) 접속하면 crypto.subtle이 없어서 직접 계산
function sha256js(t) {
    const K = [], H = [];
    let n = 2;
    for (let c = 0; c < 64; n++) { let p = true; for (let d = 2; d * d <= n; d++) if (n % d === 0) { p = false; break; } if (p) { if (c < 8) H[c] = (Math.pow(n, 1 / 2) % 1) * 2 ** 32 | 0; K[c++] = (Math.pow(n, 1 / 3) % 1) * 2 ** 32 | 0; } }
    const bytes = [...new TextEncoder().encode(t)], bitLen = bytes.length * 8;
    bytes.push(0x80); while (bytes.length % 64 !== 56) bytes.push(0);
    for (let i = 7; i >= 0; i--) bytes.push(i >= 4 ? 0 : (bitLen >>> (i * 8)) & 255);
    const rot = (x, k) => (x >>> k) | (x << (32 - k));
    for (let o = 0; o < bytes.length; o += 64) {
        const w = [];
        for (let i = 0; i < 64; i++) {
            if (i < 16) w[i] = (bytes[o + i * 4] << 24) | (bytes[o + i * 4 + 1] << 16) | (bytes[o + i * 4 + 2] << 8) | bytes[o + i * 4 + 3];
            else { const a = w[i - 15], b = w[i - 2]; w[i] = (w[i - 16] + (rot(a, 7) ^ rot(a, 18) ^ (a >>> 3)) + w[i - 7] + (rot(b, 17) ^ rot(b, 19) ^ (b >>> 10))) | 0; }
        }
        let [a, b, c, d, e, f, g, h] = H;
        for (let i = 0; i < 64; i++) {
            const t1 = (h + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
            const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
            h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
        }
        [a, b, c, d, e, f, g, h].forEach((v, i) => { H[i] = (H[i] + v) | 0; });
    }
    return H.map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('');
}
async function sha256(t) {
    try { if (crypto?.subtle) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)); return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join(''); } } catch { /* 아래로 */ }
    return sha256js(t);
}
const ADMIN_MONEY = 100000000;
const START_MONEY = 1000;
// kind: gift(캐릭터에게 주는 소모품) · potion(캐릭터 체력 회복) · perk(한 번 사면 영구)
const SHOP = [
    { id: 'flowers', kind: 'gift', price: 400, name: 'Bouquet of flowers', name_ko: '꽃다발', desc_ko: '호감↑ 경계↓', effects: { affection: 5, wariness: -2, stress: -2 } },
    { id: 'dessert', kind: 'gift', price: 300, name: 'Fancy dessert', name_ko: '고급 디저트', desc_ko: '호감↑ 공포↓', effects: { affection: 4, fear: -2, comfort: 2 } },
    { id: 'plush', kind: 'gift', price: 500, name: 'Stuffed animal', name_ko: '인형', desc_ko: '공포↓ 호감↑', effects: { affection: 3, fear: -4, stress: -3 } },
    { id: 'book', kind: 'gift', price: 500, name: 'A book to pass the time', name_ko: '책', desc_ko: '체념↑ 호감↑', effects: { affection: 3, resignation: 3, comfort: 3 } },
    { id: 'clothes', kind: 'gift', price: 800, name: 'New clothes', name_ko: '새 옷', desc_ko: '호감↑', effects: { affection: 6, comfort: 3 } },
    { id: 'accessory', kind: 'gift', price: 1000, name: 'Accessory', name_ko: '액세서리', desc_ko: '호감↑↑', effects: { affection: 8, trust: 2 } },
    { id: 'feast', kind: 'gift', price: 700, name: 'A special home-cooked meal', name_ko: '특식', desc_ko: '배고픔 0 · 호감↑ 공포↓ 경계↓', effects: { affection: 5, fear: -3, wariness: -3, comfort: 3 }, cond: { feed: true } },
    { id: 'bath', kind: 'gift', price: 700, name: 'A nice bath set', name_ko: '목욕용품 세트', desc_ko: '깨끗하게 씻김 · 호감↑ 경계↓', effects: { affection: 4, wariness: -4, stress: -3 }, cond: { clean: 'full' } },
    { id: 'kappa', kind: 'potion', price: 500, name: 'Stamina potion', name_ko: '체력 물약', desc_ko: '캐릭터 체력 +50' },
    { id: 'observe', kind: 'perk', price: 4000, name: 'Clue sight', name_ko: '단서 보기', desc_ko: '버튼마다 거절·대성공 확률과 수치가 얼마나 오를지(예: 호감+2~4) 보여요. 직접 행동의 거절 확률, 탈출 확률(시도·성공)도 숫자로 보여요' },
    { id: 'heavylock', kind: 'perk', price: 2500, name: 'Heavy lock', name_ko: '튼튼한 자물쇠', desc_ko: '감금 모드: 방 보안이 하루에 절반만 떨어져요' },
    { id: 'bed', kind: 'perk', price: 3000, name: 'Comfortable bed', name_ko: '푹신한 침대', desc_ko: '감금 모드: 밤마다 경계 −3, 공포 −1, 호감 +2' },
    { id: 'rope', kind: 'tool', price: 500, name: 'Rope', name_ko: '밧줄', desc_ko: '감금 모드: 손 묶어두기 · 완전 결박하기를 쓸 수 있어요' },
    { id: 'gag', kind: 'tool', price: 300, name: 'Gag', name_ko: '재갈', desc_ko: '감금 모드: 재갈 물리기를 쓸 수 있어요' },
    { id: 'cctv', kind: 'perk', price: 5000, name: 'Security camera', name_ko: '감시 카메라', desc_ko: '감금 모드: 탈출 시도가 성공할 확률이 절반으로' },
];
// 상점 목록: 직접 고친 목록(JSON)이 있으면 그걸, 없으면 기본 목록
// 영구 물품(perk)은 효과가 코드에 묶여 있어서 아는 것(단서 보기·자물쇠·카메라)만 쓸 수 있음
const PERK_IDS = ['observe', 'heavylock', 'cctv', 'bed'];
// 단서 보기: 산 뒤에도 상점에서 껐다 켰다 할 수 있음
function clueOn() { return owns('observe') && !store().options.hideClues; }
// 도구(tool): 한 번 사면 계속. 도구가 있어야 버튼이 생기는 명령은 명령의 tool 칸(또는 아래 기본 짝)으로 정함
// 상점 목록에 그 도구가 없으면(직접 고친 목록) 도구 없이도 쓸 수 있음
const TOOL_REQ = { 'Tie their hands': 'rope', 'Tie them up completely': 'rope', 'Gag them': 'gag' };
const TOOL_UNDO = ['Untie their hands', 'Untie their legs', 'Remove the gag']; // 푸는 버튼도 도구 칸에 같이 (도구 없어도 보임)
// 상점 도구에 적힌 명령을 지금 판의 수치에 맞춰 붙임 (수치 이름·id 둘 다 받음, 판에 없는 수치는 버림)
function toolCommands(g) {
    const st = g.board.stats, out = [];
    const idOf = (k) => st.find((x) => x.id === k || x.name === k || x.name_ko === k)?.id;
    const fix = (m, lo, hi) => { const r = {}; for (const [k, v] of Object.entries(m || {})) { const id = idOf(k); if (id) r[id] = clamp(v, lo, hi); } return r; };
    for (const it of shopList()) {
        if (it.kind !== 'tool' || !it.commands) continue;
        for (const c of it.commands) {
            if (g.board.commands.some((x) => x.name === c.name)) continue;
            const effects = fix(c.effects, -30, 30);
            if (!Object.keys(effects).length) continue;
            out.push({ ...c, effects, react: fix(c.react, -3, 3), require: fix(c.require, 0, 100), tool: it.id });
        }
    }
    return out;
}
function allCmds(g) { return [...g.board.commands, ...toolCommands(g)]; }
function toolOf(c) { return c?.tool || TOOL_REQ[c?.name] || ''; }
function missingTool(g, c) {
    const id = toolOf(c);
    if (!id || g.board.mode !== 'confine' || owns(id)) return null;
    return shopList().find((it) => it.id === id) || null;
}
function normShop(arr) {
    const out = [], seen = new Set();
    for (const x of Array.isArray(arr) ? arr : []) {
        if (!x || typeof x !== 'object') continue;
        const id = String(x.id ?? '').trim().slice(0, 40);
        const kind = ['gift', 'potion', 'perk', 'tool'].includes(x.kind) ? x.kind : null;
        if (!id || !kind || seen.has(id)) continue;
        if (kind === 'perk' && !PERK_IDS.includes(id)) continue;
        const it = {
            id, kind, price: clamp(Math.round(+x.price || 0), 0, 100000000),
            name: String(x.name || x.name_ko || id).slice(0, 60), name_ko: String(x.name_ko || x.name || id).slice(0, 40),
            desc_ko: String(x.desc_ko ?? '').slice(0, 200),
        };
        if (kind === 'gift') {
            const eff = {};
            for (const [k, v] of Object.entries(x.effects && typeof x.effects === 'object' ? x.effects : {})) if (Number.isFinite(+v)) eff[String(k)] = clamp(Math.round(+v), -30, 30);
            if (!Object.keys(eff).length) continue;
            it.effects = eff;
            const nc = normCond(x.cond); if (nc.cond) it.cond = nc.cond; // 먹이기·씻기기 같은 상태 변화
        }
        if (kind === 'potion') it.amount = clamp(Math.round(+x.amount || 50), 1, 100);
        if (kind === 'tool') {
            // 도구로 쓸 명령을 상점 쪽에 같이 적을 수 있음 (명령 편집에 tool을 따로 안 적어도 됨)
            const raw = Array.isArray(x.commands) ? x.commands : x.command ? [x.command] : [];
            const cmds = [];
            for (const c of raw.slice(0, 6)) {
                if (!c || typeof c !== 'object' || !c.name) continue;
                const nums = (m) => Object.fromEntries(Object.entries(m && typeof m === 'object' ? m : {}).filter(([, v]) => Number.isFinite(+v)).map(([k, v]) => [String(k), +v]));
                cmds.push({
                    name: String(c.name).slice(0, 24), ...(c.name_ko ? { name_ko: String(c.name_ko).slice(0, 24) } : {}),
                    desc: String(c.desc ?? '').slice(0, 140), ...(c.desc_ko ? { desc_ko: String(c.desc_ko).slice(0, 140) } : {}),
                    cost: clamp(Math.round(+c.cost || 10), 0, 100), effects: nums(c.effects), react: nums(c.react), require: nums(c.require),
                    force: !!c.force, ...(CATS.some(([k]) => k === c.cat) ? { cat: c.cat } : {}), ...normCond(c.cond),
                });
            }
            if (cmds.length) it.commands = cmds;
        }
        seen.add(id); out.push(it);
    }
    return out;
}
function shopList() {
    const c = store().shopCustom;
    const list = Array.isArray(c) ? normShop(c) : null;
    return list && list.length ? list : SHOP;
}
const shopItem = (id) => shopList().find((x) => x.id === id);
const won = (n) => `${Math.round(n).toLocaleString('ko-KR')}원`;

// ───────────────────────── 저장 ─────────────────────────
// 설정(settings.json)에는 옵션과 "판 있음" 목록만 둔다.
// 캐릭터별 진행은 실리 사용자 파일(user/files/tdc-save-xxxx.json)에 따로 저장한다.
// → 다른 기기의 낡은 화면이 설정을 저장해도 진행이 덮어써지지 않고, 설정 파일도 커지지 않는다.
function store() {
    const s = ctx().extensionSettings;
    if (!s[MODULE] && s[OLD_MODULE]) { s[MODULE] = s[OLD_MODULE]; delete s[OLD_MODULE]; ctx().saveSettingsDebounced(); }
    if (!s[MODULE]) s[MODULE] = {};
    const m = s[MODULE];
    if (!m.options || typeof m.options !== 'object') m.options = {};
    const o = m.options;
    if (!['short', 'normal', 'long', 'custom'].includes(o.narrLen)) o.narrLen = 'short';
    if (!o.lenV2) { o.narrLen = 'short'; o.lenV2 = true; } // 글 길이 기본은 짧게 (예전 '보통'에서 한 번 바꿔 둠)
    if (!Number.isFinite(o.lenMin)) o.lenMin = 150;
    if (!Number.isFinite(o.lenMax)) o.lenMax = 300;
    if (o.lang !== 'en') o.lang = 'ko';
    if (typeof o.profile !== 'string') o.profile = '';
    if (typeof o.transProfile !== 'string') o.transProfile = '';
    if (typeof o.autoTrans !== 'boolean') o.autoTrans = false;
    if (typeof o.transPrompt !== 'string' || !o.transPrompt.trim() || o.transPrompt.trim() === OLD_TRANS_PROMPT) o.transPrompt = DEFAULT_TRANS_PROMPT;
    if (o.mode !== 'free' && o.mode !== 'confine') o.mode = 'free'; // 처음엔 자유 육성(30일)이 기본
    // 소지금·소지품: 페르소나 공통
    if (!Number.isFinite(m.money)) m.money = START_MONEY; // 처음 쓰는 사람은 1000원으로 시작
    if (!Number.isFinite(m.points)) m.points = 0;
    if (!m.inv || typeof m.inv !== 'object') m.inv = {};
    if (!m.index || typeof m.index !== 'object') m.index = {};
    return m;
}
function save() { ctx().saveSettingsDebounced(); }

function fileFor(avatar) { return `tdc-save-${avatarHash(avatar)}.json`; }
function oldFileFor(avatar) { return `era-mode-${avatarHash(avatar)}.json`; } // 예전 저장 파일 이름

function avatarHash(avatar) {
    let h1 = 0x811c9dc5, h2 = 0x9747b28c;
    for (const chr of String(avatar)) {
        const c = chr.codePointAt(0);
        h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
        h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0; h2 = (h2 ^ (h2 >>> 15)) >>> 0;
    }
    return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function toBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
}

const games = new Map();      // avatar → 게임 | null(없음) | 'error'
const loadingSet = new Set();
const writeChains = new Map(); // avatar → 저장 순서 보장용

async function loadGame(avatar) {
    const res = await fetch(`/user/files/${fileFor(avatar)}?t=${Date.now()}`, { cache: 'no-store' });
    if (res.status === 404) return migrateOldFile(avatar);
    if (!res.ok) throw new Error(`불러오기 실패 (${res.status})`);
    const g = await res.json();
    return g && g.avatar === avatar && g.board ? g : null;
}

function ensureLoaded(avatar) {
    if (games.has(avatar) || loadingSet.has(avatar)) return;
    loadingSet.add(avatar);
    // 아직 끝나지 않은 저장이 있으면 그 다음에 읽기 (예전 파일을 읽는 것 방지)
    (writeChains.get(avatar) || Promise.resolve())
        .then(() => loadGame(avatar))
        .then((g) => { games.set(avatar, g); syncIndex(avatar, g); })
        .catch((err) => { console.error('[10일 챌린지]', err); games.set(avatar, 'error'); })
        .finally(() => { loadingSet.delete(avatar); render(); });
}

function getGame(avatar) {
    const g = games.get(avatar);
    return g && g !== 'error' ? g : null;
}

function syncIndex(avatar, g) {
    const idx = store().index;
    const want = g ? (g.ended ? 2 : 1) : 0; // 1 = 진행 중, 2 = 엔딩 봄
    if (want && idx[avatar] !== want) { idx[avatar] = want; save(); }
    if (!want && idx[avatar]) { delete idx[avatar]; save(); }
}

function persist(g) {
    g.updated = Date.now();
    const avatar = g.avatar;
    const body = JSON.stringify({ name: fileFor(avatar), data: toBase64(JSON.stringify(g)) });
    const prev = writeChains.get(avatar) || Promise.resolve();
    const next = prev.then(async () => {
        const res = await fetch('/api/files/upload', { method: 'POST', headers: ctx().getRequestHeaders(), body });
        if (!res.ok) throw new Error(`저장 실패 (${res.status})`);
    }).catch((err) => {
        console.error('[10일 챌린지]', err);
        toastr.error(`진행 저장에 실패했어요: ${err.message}`, '10일 챌린지');
    });
    writeChains.set(avatar, next);
    return next;
}

// 예전 이름(era-mode-*.json)으로 저장된 진행이 있으면 새 이름으로 옮기고 예전 파일은 지운다
async function migrateOldFile(avatar) {
    const res = await fetch(`/user/files/${oldFileFor(avatar)}?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const g = await res.json().catch(() => null);
    if (!g || g.avatar !== avatar || !g.board) return null;
    await persist(g);
    await fetch('/api/files/delete', { method: 'POST', headers: ctx().getRequestHeaders(), body: JSON.stringify({ path: `user/files/${oldFileFor(avatar)}` }) }).catch(() => {});
    return g;
}

async function removeGame(avatar) {
    games.set(avatar, null);
    syncIndex(avatar, null);
    await (writeChains.get(avatar) || Promise.resolve());
    try {
        const res = await fetch('/api/files/delete', { method: 'POST', headers: ctx().getRequestHeaders(), body: JSON.stringify({ path: `user/files/${fileFor(avatar)}` }) });
        if (!res.ok && res.status !== 404) throw new Error(`삭제 실패 (${res.status})`);
    } catch (err) {
        console.error('[10일 챌린지]', err);
        toastr.error(err.message, '10일 챌린지');
    }
}

// 예전 버전(설정 안에 진행 저장)에서 옮기기
async function migrateOldSaves() {
    const m = store();
    if (!m.saves || typeof m.saves !== 'object') return;
    const entries = Object.entries(m.saves);
    for (const [avatar, g] of entries) {
        if (!g || !g.board) continue;
        g.avatar = avatar;
        games.set(avatar, g);
        await persist(g);
        m.index[avatar] = 1;
    }
    delete m.saves;
    delete m.options.dayLimit;
    save();
    if (entries.length) console.log(`[10일 챌린지] 예전 진행 ${entries.length}개를 파일로 옮겼어요`);
}

// ───────────────────────── 캐릭터 · 페르소나 ─────────────────────────
// 게임에서 고른 캐릭터 (채팅에서 열려 있는 캐릭터와 상관없음)
function currentChar() {
    const c = ctx();
    const sel = store().selected;
    if (sel) {
        const found = c.characters.find((x) => x?.avatar === sel);
        if (found) return found;
    }
    if (!c.groupId && c.characters[c.characterId]) return c.characters[c.characterId];
    return c.characters.find(Boolean) || null;
}
function selectChar(avatar) { store().selected = avatar; save(); }

// 실리 페르소나 목록: [{ id(아바타 파일), name, desc }]
function personas() {
    const pu = ctx().powerUserSettings || {};
    const names = pu.personas || {};
    const descs = pu.persona_descriptions || {};
    return Object.entries(names)
        .filter(([id, name]) => id && name)
        .map(([id, name]) => ({ id, name: String(name), desc: String(descs[id]?.description || '') }));
}

// 지금 실리에서 쓰는 페르소나 (이름으로 찾음)
function activePersonaId() {
    const name1 = ctx().name1;
    return personas().find((p) => p.name === name1)?.id || '';
}

// 게임에 쓸 페르소나: 게임에 저장된 것 → 마지막으로 고른 것 → 지금 실리 페르소나
function personaOf(g) {
    const list = personas();
    const id = g?.persona ?? store().options.persona ?? activePersonaId();
    const p = list.find((x) => x.id === id);
    if (p) return p;
    // 페르소나가 지워졌거나 없음: 실리 기본 이름으로
    return { id: '', name: ctx().name1 || 'User', desc: '' };
}

// ───────────────────────── 유틸 ─────────────────────────
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = (a, b) => a + Math.random() * (b - a);
const num = (v, fallback) => (v === '' || v === null || v === undefined || !Number.isFinite(+v) ? fallback : +v);
// 수치의 바닥값: 호감 계열은 -100부터, 나머지는 0부터
const smin = (s) => (s && Number.isFinite(s.min) ? s.min : 0);
const AFFECTION_RE = /affection|favou?r|fondness|liking|호감/i;
const owns = (id) => (store().inv[id] || 0) > 0;
const isAffectionStat = (s) => AFFECTION_RE.test(`${s.id || ''} ${s.name || ''} ${s.name_ko || ''}`);
const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

// {{user}}/{{char}}는 게임에서 고른 페르소나·캐릭터 이름으로 바꾼 뒤, 나머지 매크로는 실리에 맡김
function sub(t, userName, charName) {
    let s = String(t ?? '')
        .replace(/\{\{user\}\}|<USER>/gi, userName)
        .replace(/\{\{char\}\}|<BOT>|<CHAR>/gi, charName);
    try { s = ctx().substituteParams(s, { name1Override: userName, name2Override: charName }); } catch { /* 그대로 */ }
    return s;
}

function stripThinking(t) {
    let s = String(t ?? '').replace(/<think(ing)?>[\s\S]*?<\/think(ing)?>/gi, '');
    // 닫히지 않은 생각 태그는 그 앞까지만 (생각만 하다 끊긴 경우)
    const open = s.search(/<think(ing)?>/i);
    if (open >= 0) s = s.slice(0, open);
    return s.trim();
}

// 글자 수 한도에 걸려 끊긴 글은 마지막으로 끝난 문장까지만 남긴다
// 장면 맨 앞에 붙는 제목 줄 ([제목], 【제목】, # 제목, **제목**)은 떼어냄
// 장면 뒤에 AI가 상태창(날짜·장소 줄, [OO's State], 수치 목록)을 따라 붙이면 그 부분부터 잘라냄
function stripStatusTail(text) {
    const t = String(text || '');
    const lines = t.split('\n');
    const head = /^\s*(?:🗓|📅|📍|⏰|\[[^\]\n]{0,40}(?:State|Status|Condition|Security|상태|상황)[^\]\n]{0,40}\]|(?:[-*]\s*)?\**[A-Za-z가-힣' ]{2,30}\**\s*[:：]\s*-?\d+\s*\/\s*100)/i;
    let pos = 0;
    for (let i = 0; i < lines.length; i++) {
        if (pos > t.length * 0.3 && head.test(lines[i])) return lines.slice(0, i).join('\n').replace(/[\s\-—*_]+$/, '').trim();
        pos += lines[i].length + 1;
    }
    return t;
}

function stripLeadTitle(text) {
    let t = String(text || '').replace(/^\s+/, '');
    for (let i = 0; i < 2; i++) {
        const m = t.match(/^(?:\[[^\]\n]{1,60}\]|【[^】\n]{1,60}】|#{1,6}[^\n]{1,80}|\*\*[^*\n]{1,60}\*\*|<h\d[^>]*>[\s\S]{0,80}?<\/h\d>)[ \t]*(?:\n|$)/);
        if (!m) break;
        t = t.slice(m[0].length).replace(/^\s+/, '');
    }
    return t || String(text || '');
}

function trimCut(text) {
    const t = String(text || '').trim();
    const m = t.match(/^[\s\S]*[.!?。…"”’」』)\]~\*](?=\s|$)/);
    return m && m[0].length > t.length * 0.5 ? m[0].trim() : t;
}

const AI_TIMEOUT_MS = 300000; // 5분 동안 답이 없으면 끊고 다음 요청이 막히지 않게
let stHelpers = null;
async function st() { if (!stHelpers) stHelpers = await import('/script.js'); return stHelpers; }

function extractJson(text) {
    const t = stripThinking(text).replace(/```(json)?/gi, '');
    const start = t.indexOf('{');
    if (start < 0) return null;
    let depth = 0, inStr = false, escp = false;
    for (let i = start; i < t.length; i++) {
        const ch = t[i];
        if (inStr) {
            if (escp) escp = false; else if (ch === '\\') escp = true; else if (ch === '"') inStr = false;
            continue;
        }
        if (ch === '"') inStr = true;
        else if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (depth === 0) { try { return JSON.parse(t.slice(start, i + 1)); } catch { return null; } } }
    }
    return null;
}

function cardText(ch, persona) {
    const u = persona.name;
    const parts = [`Name: ${ch.name}`];
    if (ch.description) parts.push(`Description:\n${sub(ch.description, u, ch.name)}`);
    if (ch.personality) parts.push(`Personality:\n${sub(ch.personality, u, ch.name)}`);
    if (ch.scenario) parts.push(`Scenario:\n${sub(ch.scenario, u, ch.name)}`);
    if (ch.mes_example) parts.push(`Example dialogue:\n${sub(ch.mes_example, u, ch.name).slice(0, 1500)}`);
    return parts.join('\n\n').slice(0, 9000);
}

function personaText(persona, ch) {
    const d = persona.desc ? `\n${sub(persona.desc, persona.name, ch.name).slice(0, thrift() ? 600 : 1500)}` : '';
    return `Name: ${persona.name}${d}`;
}

// 토큰 절약 모드(기본): 매 장면마다 카드 전체 대신 판 만들 때 만든 짧은 캐릭터 정리본을 보내고, 최근 장면·요약도 줄인다
const thrift = () => store().options.ctx !== 'full';

function charSheet(g, ch, persona) {
    // 관계를 안 가져온 판은 확장용 정리본(관계를 뺀 것)만 씀
    if ((thrift() || g.board.noRelation) && g.board.charBrief) return `Name: ${ch.name}\n${g.board.charBrief}`;
    return cardText(ch, persona);
}

// 캐릭터 카드 → 짧은 정리본 (판 만들 때 한 번만)
async function makeBrief(ch, persona, { noRelation = false, words = 220 } = {}) {
    let spec = BRIEF_SPEC.replace('at most 220 words', `at most ${words} words`);
    if (noRelation) {
        spec = spec.replace('their background and relationship to the player', 'their background');
        spec += ` IMPORTANT: leave out any existing relationship, shared history, feelings or prior connection between ${ch.name} and the player (${persona.name} / {{user}}). In this game they meet as strangers; do not mention the player at all.`;
    }
    const out = await ai('You condense character sheets for a text game. Output only the condensed sheet, in English, no preamble.',
        `[Character sheet]\n${cardText(ch, persona)}\n\n[Player]\n${personaText(persona, ch)}\n\n${spec}`, words > 300 ? 3000 : 2000);
    return String(out || '').trim().slice(0, 4000);
}
const BRIEF_SPEC = 'Condense the character sheet into a compact reference of at most 220 words that a narrator needs to play this character: core personality, how they talk (with 2 short sample lines in their voice), appearance in one line, their background and relationship to the player, and any hard facts or rules from the sheet. Keep names exact. Drop everything else.';

// ───────────────────────── AI 호출 ─────────────────────────
// 실리 "연결 프로필"(Connection Manager) 목록
function profiles() {
    const list = ctx().extensionSettings?.connectionManager?.profiles;
    return Array.isArray(list) ? list.filter((p) => p && p.id) : [];
}

// AI 호출은 한 번에 하나씩만 보낸다 (겹치면 실리의 임시 응답 길이 복원이 꼬여서 프리셋 최대 토큰이 바뀜)
let aiChain = Promise.resolve();
let aiPending = 0; // 대기·진행 중인 AI 호출 수 (요약처럼 화면에 안 보이는 것 포함)
function ai(systemPrompt, prompt, responseLength = null, profileId = store().options.profile, presetNames = null) {
    aiPending++;
    const run = aiChain.then(() => aiNow(systemPrompt, prompt, responseLength, profileId, presetNames));
    aiChain = run.catch(() => {});
    run.finally(() => { aiPending--; }).catch(() => {});
    return run;
}

// ───────── 프리셋 안의 프롬프트 글 (켜 두면 장면·엔딩 글에만 붙임) ─────────
// 채팅 완성(chat completion) 프리셋의 켜진 항목을 순서대로 꺼낸다. 채팅 기록·카드 같은 표시용 칸(marker)은 뺀다.
// 채팅 기록 칸보다 앞에 있는 글은 우리 지시문 앞에, 뒤에 있는 글(탈옥·프리필 등)은 우리 요청 뒤에 붙인다.
// 프리셋 글 안의 {{description}}·{{lastMessage}} 같은 매크로는 실리에서 지금 열린 캐릭터 카드·채팅을 끌어옴
// → 이 판 캐릭터가 아닌 다른 캐릭터 정보가 섞일 수 있어서 비워 둔다 (캐릭터 정보는 확장 지시문에 따로 있음)
const BLANK_MACROS = Object.fromEntries(['description', 'personality', 'scenario', 'persona', 'charPrompt', 'charInstruction', 'charJailbreak',
    'mesExamples', 'mesExamplesRaw', 'charDepthPrompt', 'creatorNotes', 'charVersion', 'char_version', 'lastMessage', 'lastMessageId', 'lastCharMessage',
    'lastUserMessage', 'firstIncludedMessageId', 'firstDisplayedMessageId', 'lastSwipeId', 'currentSwipeId', 'input', 'summary', 'authorsNote', 'worldInfo', 'loreBooks'].map((k) => [k, '']));

function presetParts(pid, names) {
    let preset = null;
    const src = presetSource();
    try {
        if (src && src !== '@conn') {
            // 실리에 저장된 채팅 완성 프리셋을 이름으로 (확장용으로 가볍게 만든 것 등)
            preset = ctx().getPresetManager?.('openai')?.getCompletionPresetByName(src) ?? null;
        } else if (pid) {
            const prof = profiles().find((x) => x.id === pid);
            if (prof?.preset) preset = ctx().getPresetManager?.('openai')?.getCompletionPresetByName(prof.preset) ?? null;
        } else if (ctx().mainApi === 'openai') {
            preset = ctx().chatCompletionSettings;
        }
    } catch (err) { console.warn('[10일 챌린지] 프리셋을 못 읽었어요', err); }
    if (!preset || !Array.isArray(preset.prompts) || !Array.isArray(preset.prompt_order)) return null; // 텍스트 완성 프리셋 등은 프롬프트 글이 없음
    const byId = new Map(preset.prompts.map((x) => [x.identifier, x]));
    const order = preset.prompt_order.find((x) => x.character_id === 100001) || preset.prompt_order.find((x) => x.character_id === 100000) || preset.prompt_order[0];
    const before = [], after = [];
    let pastHistory = false;
    for (const it of order?.order || []) {
        if (it.identifier === 'chatHistory') { pastHistory = true; continue; }
        if (!it.enabled) continue;
        const pr = byId.get(it.identifier);
        if (!pr || pr.marker || !String(pr.content || '').trim()) continue;
        // 변수를 바꾸는 매크로({{setvar}} 등)는 실리에서 지금 열린 채팅의 변수를 건드리므로 빼고 보냄
        let content = String(pr.content).replace(/\{\{\s*(setvar|addvar|incvar|decvar|setglobalvar|addglobalvar|incglobalvar|decglobalvar|flushvar|flushglobalvar)\s*::[\s\S]*?\}\}/gi, '');
        try { content = ctx().substituteParams(content, { name1Override: names?.user, name2Override: names?.char, replaceCharacterCard: false, dynamicMacros: BLANK_MACROS }); } catch { /* 매크로 치환 실패 시 원문 */ }
        if (!String(content).trim()) continue;
        const msg = { role: ['system', 'user', 'assistant'].includes(pr.role) ? pr.role : 'system', content };
        (pastHistory || pr.injection_position === 1 ? after : before).push(msg);
    }
    return before.length || after.length ? { before, after } : null;
}

function buildMessages(systemPrompt, prompt, pid, presetNames) {
    const ours = [{ role: 'system', content: systemPrompt }, { role: 'user', content: prompt }];
    if (!presetNames || !presetSource()) return ours;
    const parts = presetParts(pid, presetNames);
    if (!parts) return ours;
    // 확장이 읽어야 하는 형식(엔딩 등급·수치 표시)이 묻히지 않게, 우리 요청은 프리셋 뒷글보다 뒤에 둔다. 끝의 프리필(assistant)만 맨 끝.
    const tail = [];
    const after = [...parts.after];
    while (after.length && after[after.length - 1].role === 'assistant') tail.unshift(after.pop());
    return [...parts.before, ours[0], ...after, ours[1], ...tail];
}

async function aiNow(systemPrompt, prompt, responseLength, pid, presetNames) {
    if (pid) {
        // 고른 연결 프로필로 따로 요청 — 실리 메인 연결은 바뀌지 않음
        const p = profiles().find((x) => x.id === pid);
        if (!p) throw new Error('고른 연결 프로필을 찾을 수 없어요. 메뉴에서 다시 골라주세요');
        const svc = ctx().ConnectionManagerRequestService;
        if (!svc?.sendRequest) throw new Error('실리의 Connection Manager 확장이 꺼져 있어요');
        const messages = buildMessages(systemPrompt, prompt, pid, presetNames);
        let request = messages;
        // 텍스트 완성 방식 프로필이면 문자열 프롬프트로 바꿔야 함
        try { if (typeof svc.constructPrompt === 'function') request = svc.constructPrompt(messages, p.id); } catch { request = messages; }
        // 생각(reasoning)을 길게 하는 모델은 글자 수 한도를 생각에 다 써서 빈 답이 올 수 있음 → 한도를 늘려 한 번 더
        let max = responseLength || 3000;
        for (let tries = 0; tries < 2; tries++) {
            const ac = new AbortController();
            const timer = setTimeout(() => ac.abort(), AI_TIMEOUT_MS);
            let raw;
            try {
                raw = await svc.sendRequest(p.id, request, max, { stream: false, extractData: false, includePreset: true, includeInstruct: false, signal: ac.signal }, {});
            } catch (err) {
                if (ac.signal.aborted) throw new Error('AI가 5분 넘게 답이 없어서 끊었어요');
                throw new Error(err?.cause?.message || err?.message || String(err));
            } finally { clearTimeout(timer); }
            const ch0 = raw?.choices?.[0];
            const finish = ch0?.finish_reason || raw?.stop_reason || '';
            let text = '';
            try { text = (await st()).extractMessageFromData(raw, ch0?.message ? 'openai' : 'textgenerationwebui'); } catch { /* 아래에서 직접 */ }
            if (!text) text = ch0?.message?.content ?? ch0?.text ?? raw?.content?.[0]?.text ?? '';
            if (Array.isArray(text)) text = text.map((x) => x?.text || '').join('');
            text = stripThinking(text);
            const cut = /length|max_tokens/i.test(finish);
            if (text) return cut ? trimCut(text) : text;
            if (!cut || tries) break;
            max = Math.min(max * 2 + 2000, 16000);
            console.warn(`[10일 챌린지] 생각만 하다 한도에 걸림 — 한도 ${max}로 다시 요청`);
        }
        throw new Error('AI가 빈 답을 줬어요 (생각만 길게 하다 글자 수 한도에 걸렸을 수 있어요. 프리셋 글 보내기를 끄거나 다시 시도해 보세요)');
    }
    // 메인 API: 응답 길이는 실리 프리셋을 그대로 따른다 (덮어쓰면 프리셋 값이 바뀔 위험)
    const messages = buildMessages(systemPrompt, prompt, '', presetNames);
    const once = async () => stripThinking(messages.length > 2 ? await ctx().generateRaw({ prompt: messages }) : await ctx().generateRaw({ systemPrompt, prompt }));
    const first = await once();
    return first || once(); // 빈 답이면 한 번 더
}

function profileSelect(id, cur, mainLabel) {
    const list = profiles();
    const missing = cur && !list.some((p) => p.id === cur);
    return `<select id="${id}" ${busy ? 'disabled' : ''}>
  <option value="" ${cur ? '' : 'selected'}>${esc(mainLabel)}</option>
  ${list.map((p) => `<option value="${esc(p.id)}" ${p.id === cur ? 'selected' : ''}>${esc(p.name || p.id)}${p.model ? ` · ${esc(p.model)}` : ''}</option>`).join('')}
  ${missing ? `<option value="${esc(cur)}" selected>(없어진 프로필)</option>` : ''}
</select>`;
}

// ───────────────────────── 이중 언어 표시 ─────────────────────────
// 영어 판에서는 name/title/levels 등이 영어(AI에 보내는 값), *_ko가 화면 표시용 한국어.
const ko = (obj, key) => (obj && obj[`${key}_ko`]) || (obj && obj[key]) || '';
function koLevels(stat) {
    return Array.isArray(stat.levels_ko) && stat.levels_ko.length === stat.levels.length ? stat.levels_ko : stat.levels;
}

// ───────────────────────── 기본 판 ─────────────────────────
// 기본 모드: 감금 10일. 캐릭터를 어떻게든 방에 붙잡아 두고 10일을 버텨야 한다.
function confineTemplate(ch) {
    const en = true; // AI에 보내는 값은 영어, 화면 표시는 *_ko
    const t = (e, k) => (en ? e : k);
    const stats = [
        ['wariness', 'Wariness', '경계', 70, ['Unguarded', 'Softening', 'Guarded', 'Suspicious', 'Hostile'], ['무방비', '누그러짐', '경계', '의심', '적대'], true, 'How much they distrust the player', '플레이어를 얼마나 경계하는지'],
        ['fear', 'Fear', '공포', 40, ['Calm', 'Uneasy', 'Scared', 'Terrified', 'Panicking'], ['평온', '불안', '두려움', '공포', '패닉'], true, 'How frightened they are', '얼마나 겁에 질렸는지'],
        ['escape', 'Will to escape', '탈출 의지', 60, ['Gave up', 'Wavering', 'Watching for a chance', 'Determined', 'Desperate'], ['포기', '흔들림', '기회를 엿봄', '결심', '필사적'], true, 'How badly they want out. High = escape attempts', '나가고 싶은 마음. 높으면 탈출을 시도한다'],
        ['resignation', 'Resignation', '체념', 0, ['Defiant', 'Doubting', 'Worn down', 'Accepting', 'Settled in'], ['반항', '의심', '지침', '받아들임', '순응'], false, 'How far they have accepted the situation', '이 상황을 얼마나 받아들였는지'],
        ['affection', 'Affection', '호감', 5, ['Hostile', 'Cold', 'Indifferent', 'Fond', 'Attached'], ['적의', '냉담', '무덤덤', '호감', '애착'], false, 'How they feel about the player', '플레이어에 대한 감정'],
        ['security', 'Room security', '방 보안', 60, ['Wide open', 'Loose', 'Locked', 'Secure', 'Airtight'], ['허술', '느슨', '잠김', '단단', '철통'], false, `How well the room is secured. Drops by ${SECURITY_DECAY} every day`, `방이 얼마나 단단히 잠겼는지. 하루마다 ${SECURITY_DECAY}씩 떨어짐`],
    ].map(([id, ne, nk, start, le, lk, negative, de, dk]) => ({
        id, start, negative,
        name: t(ne, nk), levels: t(le, lk), desc: t(de, dk),
        ...(en ? { name_ko: nk, levels_ko: lk, desc_ko: dk } : {}),
    }));
    const cmds = [
        // react: 이 명령이 먹히는지 볼 때 참고하는 수치(+면 높을수록 잘 먹힘, -면 높을수록 안 먹힘)
        // force: 캐릭터가 거절할 수 없는 행동(플레이어 혼자 하거나 강제로 하는 것) — 수치는 효과 크기에만 영향
        ['Bring a meal', '식사 가져다주기', 'Bring food into the room', '방에 먹을 것을 가져다준다', 5, {}, { wariness: -3, fear: -2, affection: 2 }, { wariness: -1, affection: 1 }, false, { feed: true }],
        ['Talk to them', '말 걸기', 'Sit down and talk', '앉아서 말을 건다', 5, {}, { wariness: -3, affection: 2, escape: -1 }, { wariness: -1, affection: 1, fear: -0.5 }],
        ['Check the locks', '문단속 점검', 'Check the door, the window and the locks', '문·창문·자물쇠를 점검한다', 5, {}, { security: 25 }, {}, true],
        ['Intimidate', '위협하기', 'Make it clear what happens if they try to leave', '도망치면 어떻게 되는지 똑똑히 알려준다', 10, {}, { fear: 10, escape: -8, wariness: 5, affection: -5 }, { fear: 1, resignation: 0.5 }, true],
        ['Soothe', '달래기', 'Calm them down', '진정시킨다', 10, {}, { fear: -8, wariness: -4, affection: 2, escape: 2 }, { wariness: -1, affection: 1 }],
        ['"No one is coming"', '"아무도 안 와"', 'Tell them nobody is looking for them', '아무도 찾으러 오지 않는다고 말한다', 10, {}, { resignation: 8, escape: -7, fear: 4, affection: -2 }, { resignation: 1, fear: 0.5, escape: -0.5 }, true],
        ['Stand guard at the door', '문 앞 지키기', 'Stay by the door for a long while', '한참 동안 문 앞을 지킨다', 20, {}, { security: 15, escape: -3, fear: 3 }, {}, true],
        // ── 추가 명령 ──
        ['Ask about their past', '지난 이야기 묻기', 'Ask about their life before this', '여기 오기 전 삶에 대해 묻는다', 5, {}, { wariness: -2, affection: 3, escape: 1 }, { wariness: -1, affection: 1 }],
        ['Ask what they want to eat', '먹고 싶은 것 묻기', 'Ask what they would like for the next meal', '다음 끼니로 뭘 먹고 싶은지 묻는다', 5, {}, { wariness: -2, affection: 2, resignation: 1 }, { wariness: -1, affection: 0.5 }],
        ['Read to them', '책 읽어주기', 'Read a book aloud to pass the time', '시간을 보내라고 책을 소리 내어 읽어준다', 5, {}, { fear: -4, resignation: 2, affection: 1 }, { fear: -0.5, affection: 0.5 }],
        ['Tend to their wounds', '몸 상태 챙기기', 'Check on scrapes, bruises and how they are feeling', '다친 데나 아픈 데가 없는지 챙긴다', 10, {}, { wariness: -5, fear: -3, affection: 4 }, { wariness: -1, fear: -0.5 }],
        ['Apologize', '사과하기', 'Apologize for what you have done', '이렇게 한 것을 사과한다', 10, {}, { wariness: -3, affection: 3, escape: 2 }, { affection: 1, wariness: -1 }],
        ['Bring news from outside', '바깥 소식 전하기', 'Tell them what is happening outside', '바깥에서 무슨 일이 있는지 알려준다', 10, {}, { affection: 3, wariness: -3, fear: -2, escape: 4 }, { affection: 0.5, wariness: -0.5 }],
        ['Silent treatment', '말 안 하기', 'Come in, do what needs doing and leave without a word', '들어와서 할 일만 하고 아무 말 없이 나간다', 5, {}, { resignation: 4, fear: 3, affection: -2, wariness: 2 }, { resignation: 0.5 }, true],
        ['Leave them alone', '혼자 두기', 'Lock the door and leave them alone for hours without a word', '문을 잠그고 몇 시간이고 혼자 내버려 둔다', 5, {}, { fear: 6, resignation: 3, affection: -2, wariness: 2, escape: 2 }, { fear: 1, resignation: 0.5 }, true],
        ['Tie their hands', '손 묶어두기', 'Bind their hands so they cannot work at the lock', '자물쇠를 만지지 못하게 손을 묶어둔다', 10, {}, { escape: -9, security: 10, fear: 7, wariness: 6, affection: -6 }, { fear: 1, resignation: 0.5 }, true, { bound: true }],
        // ── 위협·폭력: 호감↓ 공포↑ (거절 없이 일어남) ──
        ['Slap them', '뺨 때리기', 'Slap them across the face', '뺨을 때린다', 10, {}, { fear: 12, escape: -6, wariness: 8, affection: -9, resignation: 3 }, { fear: 1, resignation: 0.5 }, true],
        ['Hit them', '때리기', 'Hit them hard', '세게 때린다', 15, {}, { fear: 18, escape: -9, wariness: 10, affection: -14, resignation: 4 }, { fear: 1.5, resignation: 0.5 }, true],
        ['Untie their hands', '손 풀어주기', 'Untie the binding on their hands', '묶어둔 손을 풀어준다', 5, {}, { wariness: -4, fear: -3, affection: 3, escape: 3, security: -8 }, {}, true, { bound: false, full: false }],
        ['Tie them up completely', '완전 결박하기', 'Tie their wrists and ankles so they can barely move', '손목과 발목을 묶어 거의 움직이지 못하게 한다', 15, {}, { escape: -14, security: 15, fear: 10, wariness: 8, affection: -8, resignation: 2 }, { fear: 1, resignation: 0.5 }, true, { bound: true, full: true }],
        ['Untie their legs', '다리는 풀어주기', 'Loosen the ropes on their ankles, leaving only the hands tied', '발목 밧줄은 풀고 손만 묶어 둔다', 5, {}, { wariness: -2, fear: -2, affection: 2, escape: 2, security: -5 }, {}, true, { full: false }],
        ['Gag them', '재갈 물리기', 'Gag them so they cannot call for help', '소리치지 못하게 재갈을 물린다', 10, {}, { escape: -6, security: 8, fear: 7, wariness: 6, affection: -6, resignation: 1 }, { fear: 1 }, true, { gag: true }],
        ['Remove the gag', '재갈 풀어주기', 'Take the gag out', '재갈을 풀어준다', 5, {}, { wariness: -3, fear: -2, affection: 2, escape: 1 }, {}, true, { gag: false }],
        // ── 돌보기: 씻기·옷 ──
        ['Tell them to wash up', '씻으라고 하기', 'Bring towels and tell them to go wash up', '수건을 건네고 씻고 오라고 한다', 5, {}, { resignation: 2, wariness: -1, fear: -1 }, { resignation: 1, wariness: -0.5 }, false, { clean: 'self' }],
        ['Wash them', '씻겨주기', 'Help them wash up with warm water and a towel', '따뜻한 물과 수건으로 씻겨준다', 15, { affection: 20 }, { affection: 4, wariness: -3, fear: -2, resignation: 2 }, { affection: 1.5, wariness: -1.5, fear: -0.5 }, false, { clean: 'full' }],
        ['Give them a change of clothes', '갈아입을 옷 주기', 'Bring clean clothes for them to change into', '깨끗한 갈아입을 옷을 가져다준다', 5, {}, { wariness: -2, affection: 2, resignation: 1 }, { wariness: -0.5, affection: 0.5 }, false, { clothes: true }],
        ['Ask if they need anything', '필요한 거 묻기', 'Ask if there is anything they need', '필요한 게 있는지 묻는다', 5, {}, { wariness: -2, affection: 2, fear: -1 }, { wariness: -0.5, affection: 0.5 }],
        ['Bring a snack', '간식 가져다주기', 'Bring a little something to eat between meals', '끼니 사이에 먹을 것을 조금 가져다준다', 5, {}, { affection: 2, wariness: -1, fear: -1 }, { affection: 0.5, wariness: -0.5 }, false, { snack: true }],
        ['Bring a blanket', '담요 가져다주기', 'Bring a warm blanket and drape it over them', '따뜻한 담요를 가져다 덮어준다', 5, {}, { fear: -3, wariness: -2, affection: 2 }, { wariness: -0.5, fear: -0.5 }],
        ['Tidy up the room', '방 치워주기', 'Clean up the room and change the bedding', '방을 치우고 이부자리를 갈아준다', 10, {}, { wariness: -2, resignation: 2, affection: 1 }, { resignation: 0.5 }, true, { tidy: true }],
        ['Rub their sore wrists', '손목 주물러주기', 'Rub the red marks the rope left on their wrists', '밧줄 자국이 남은 손목을 주물러준다', 10, { affection: 10 }, { affection: 4, fear: -3, wariness: -3 }, { affection: 1, wariness: -1 }],
        ['Brush their hair', '머리 빗어주기', 'Gently brush and tidy their hair', '헝클어진 머리를 살살 빗어준다', 10, { affection: 20 }, { affection: 4, fear: -2, resignation: 2, wariness: -2 }, { affection: 1, wariness: -1 }],
        ['Eat together', '같이 밥 먹기', 'Sit down and share a meal with them', '같이 앉아서 밥을 먹는다', 10, { affection: 15 }, { wariness: -5, fear: -2, affection: 5, resignation: 2 }, { affection: 1, wariness: -1 }, false, { feed: true }],
        ['Play a game together', '같이 게임하기', 'Play cards or a board game together', '카드나 보드게임을 같이 한다', 10, { affection: 20 }, { affection: 5, wariness: -3, escape: -2, resignation: 2 }, { affection: 1, wariness: -0.5 }],
        // ── 스킨십 (호감 조건) ──
        ['Pat their head', '머리 쓰다듬기', 'Gently pat their head', '머리를 살며시 쓰다듬는다', 5, { affection: 15 }, { affection: 3, fear: -2, wariness: 2 }, { affection: 1, wariness: -1, fear: -0.5 }],
        ['Hold hands', '손잡기', 'Take their hand and hold it', '손을 잡는다', 10, { affection: 25 }, { affection: 5, wariness: -4, fear: -2 }, { affection: 1, wariness: -1 }],
        ['Hug', '포옹하기', 'Pull them into a hug', '꼭 안아준다', 10, { affection: 40 }, { affection: 7, fear: -5, wariness: -5, escape: -3 }, { affection: 1.5, wariness: -1, fear: -0.5 }],
        ['Kiss', '키스하기', 'Kiss them', '입을 맞춘다', 15, { affection: 60 }, { affection: 10, escape: -6, resignation: 3, wariness: -4 }, { affection: 2, wariness: -1 }],
        ['Promise to let them go', '보내주겠다고 약속', 'Promise to let them go someday', '언젠가 보내주겠다고 약속한다', 10, { affection: 25 }, { escape: -10, wariness: -5, affection: 3 }, { affection: 1, wariness: -1 }],
        ['Let them walk the house', '집 안 걷게 해주기', 'Let them out of the room for a while', '잠시 방 밖으로 나오게 해준다', 15, { affection: 30 }, { wariness: -8, fear: -4, affection: 6, security: -15 }, { affection: 1, wariness: -1 }],
        ['Open up to them', '속마음 털어놓기', 'Tell them why you did this', '왜 이렇게 했는지 털어놓는다', 15, { affection: 40 }, { affection: 8, escape: -6, resignation: 3 }, { affection: 1.5, wariness: -1 }],
    ].map(([ne, nk, de, dk, cost, require, effects, react, force, cond]) => ({
        name: t(ne, nk), desc: t(de, dk), cost: cost * COST_MULT, require, effects, react: react || {}, force: !!force, ...(cond ? { cond } : {}),
        ...(en ? { name_ko: nk, desc_ko: dk } : {}),
    }));
    const ms = [
        ['resignation', 50, 'Stopped trying the door', '더는 문고리를 돌려보지 않는다', ['Resigned', '체념', 'Escape drops faster', '탈출 의지가 더 빨리 꺾인다', { escape: 1.3 }]],
        ['affection', 50, 'A strange attachment', '묘한 애착', ['Attached', '애착', 'Affection grows faster', '호감이 더 잘 오른다', { affection: 1.2 }]],
        ['fear', 80, 'Breaking point', '한계', ['Fragile', '무너짐', 'Fear rises faster', '공포가 더 쉽게 오른다', { fear: 1.3 }]],
        ['affection', 80, "I don't want to leave", '나가고 싶지 않아', null],
    ].map(([stat, at, te, tk, tal]) => ({
        stat, at, title: t(te, tk), ...(en ? { title_ko: tk } : {}),
        talent: tal ? { name: t(tal[0], tal[1]), desc: t(tal[2], tal[3]), mult: tal[4], ...(en ? { name_ko: tal[1], desc_ko: tal[3] } : {}) } : null,
    }));
    const prem = [
        `${ch.name} wakes up locked in a room. The player has to keep ${ch.name} in this room for ten days, by whatever means it takes. If ${ch.name} gets out, it is over.`,
        `${ch.name}는(은) 잠긴 방 안에서 눈을 뜬다. 플레이어는 어떻게 해서든 10일 동안 ${ch.name}를(을) 이 방에 붙잡아 둬야 한다. 빠져나가면 끝이다.`,
    ];
    return {
        mode: 'confine',
        title: t('Ten Days in the Locked Room', '잠긴 방의 10일'),
        premise: t(...prem),
        playerRole: t('The one who locked them in', '가둔 사람'),
        ...(en ? { title_ko: '잠긴 방의 10일', premise_ko: prem[1], playerRole_ko: '가둔 사람' } : {}),
        dayLimit: 10,
        escape: { stat: 'escape', guard: 'security' },
        stats, talents: [], commands: cmds, milestones: ms,
    };
}

function defaultTemplate(ch, lang = 'ko', mode = 'free') {
    if (mode === 'confine') return confineTemplate(ch);
    const en = true; // AI에 보내는 값은 영어, 화면 표시는 *_ko
    // [영어, 한국어]
    const t = (e, k) => (en ? e : k);
    const stats = [
        ['affection', 'Affection', '호감', 0, ['Dislike', 'Wary', 'Indifferent', 'Fond', 'Deeply devoted'], ['싫어함', '경계', '무관심', '애정', '깊은 애정']],
        ['trust', 'Trust', '신뢰', 10, ['Distrust', 'Cautious', 'Trusting', 'Relying', 'Absolute trust'], ['불신', '조심스러움', '믿음', '의지', '절대적 신뢰']],
        ['comfort', 'Comfort', '편안함', 20, ['Tense', 'Awkward', 'At ease', 'Relaxed', 'Completely unguarded'], ['긴장', '어색함', '편함', '느긋함', '완전히 풀어짐']],
        ['stress', 'Stress', '스트레스', 20, ['Calm', 'Slightly on edge', 'Irritable', 'Near the limit', 'About to snap'], ['평온', '약간', '예민', '한계 직전', '폭발 직전'], true],
    ].map(([id, ne, nk, start, le, lk, negative]) => ({
        id, start, negative: !!negative,
        name: t(ne, nk), levels: t(le, lk),
        ...(en ? { name_ko: nk, levels_ko: lk } : {}),
    }));
    const cmds = [
        // [영어 이름, 버튼 이름, 영어 설명, 설명, 체력(×2 전), 조건, 효과, 반응 참고 수치, 종류]
        // ── 상호작용 ──
        ['Talk', '대화하기', 'Chat about this and that', '이런저런 이야기를 나눈다', 5, {}, { affection: 4, trust: 3, comfort: 3 }, { comfort: 1, stress: -1 }, 'talk'],
        ['Compliment', '칭찬하기', 'Give a sincere compliment', '진심으로 칭찬한다', 5, {}, { affection: 6, stress: -3 }, { affection: 1 }, 'talk'],
        ['Ask how they are doing', '안부 묻기', 'Ask how their day has been', '오늘 하루 어땠는지 묻는다', 5, {}, { comfort: 4, trust: 2, stress: -2 }, { comfort: 1 }, 'talk'],
        ['Cheer them on', '응원하기', 'Encourage them about something they are working on', '하고 있는 일을 응원해준다', 5, {}, { stress: -5, trust: 2, affection: 2 }, { trust: 1 }, 'talk'],
        ['Tease', '놀리기', 'Play a light prank', '살짝 장난을 친다', 5, {}, { comfort: 4, stress: 5, affection: 1 }, { comfort: 1, stress: -1 }, 'talk'],
        ['Apologize', '사과하기', 'Apologize for something you did', '잘못한 일을 사과한다', 10, {}, { trust: 4, stress: -4, affection: 1 }, { trust: 1, stress: -1 }, 'talk'],
        ['Ask a favor', '부탁하기', 'Ask for something', '무언가를 부탁한다', 10, { trust: 30 }, { trust: 5, stress: 4 }, { trust: 1 }, 'talk'],
        ['Listen to worries', '고민 들어주기', 'Listen to what is on their mind', '속마음을 들어준다', 15, { comfort: 30 }, { trust: 8, stress: -8, affection: 3 }, { comfort: 1, trust: 1 }, 'talk'],
        ['Share a secret', '비밀 털어놓기', 'Tell them something you have never told anyone', '아무에게도 안 한 이야기를 털어놓는다', 10, { trust: 40 }, { trust: 8, affection: 4, comfort: 2 }, { trust: 1 }, 'talk'],
        // ── 함께하기 ──
        ['Eat together', '같이 밥 먹기', 'Share a meal', '함께 식사한다', 10, {}, { comfort: 6, affection: 3, stress: -4 }, { comfort: 1 }, 'together'],
        ['Take a walk together', '같이 산책하기', 'Go for a walk around the neighborhood', '동네를 함께 걷는다', 10, {}, { comfort: 5, stress: -6, affection: 2 }, { comfort: 1 }, 'together'],
        ['Play a game together', '같이 게임하기', 'Play a game together', '같이 게임을 한다', 10, {}, { comfort: 5, affection: 3, stress: -3 }, { comfort: 1 }, 'together'],
        ['Help with chores', '집안일 도와주기', 'Help them with chores or errands', '집안일이나 볼일을 도와준다', 10, {}, { trust: 4, stress: -5, affection: 2 }, { trust: 1 }, 'together'],
        ['Cook together', '같이 요리하기', 'Cook something together', '함께 요리를 한다', 10, { comfort: 20 }, { comfort: 6, affection: 4, trust: 2 }, { comfort: 1 }, 'together'],
        ['Watch a movie together', '같이 영화 보기', 'Watch a movie side by side', '나란히 앉아 영화를 본다', 10, { comfort: 25 }, { comfort: 6, affection: 4, stress: -4 }, { comfort: 1, affection: 1 }, 'together'],
        ['Go out together', '같이 외출하기', 'Head out somewhere together', '밖으로 나간다', 20, { affection: 40 }, { affection: 8, comfort: 6, stress: -6 }, { affection: 1, comfort: 1 }, 'together'],
        // ── 스킨십 ──
        ['Pat their head', '머리 쓰다듬기', 'Gently pat their head', '머리를 살며시 쓰다듬는다', 5, { affection: 15 }, { affection: 4, comfort: 3, stress: -2 }, { affection: 1 }, 'touch'],
        ['Hold hands', '손잡기', 'Take their hand and hold it', '손을 잡는다', 10, { affection: 25 }, { affection: 6, comfort: 4, trust: 2 }, { affection: 1, comfort: 1 }, 'touch'],
        ['Hug', '포옹하기', 'Pull them into a hug', '꼭 안아준다', 10, { affection: 40, comfort: 30 }, { affection: 8, comfort: 5, stress: -5 }, { affection: 1, comfort: 1 }, 'touch'],
        ['Kiss', '키스하기', 'Kiss them', '입을 맞춘다', 15, { affection: 60, trust: 40 }, { affection: 12, trust: 4, comfort: 3 }, { affection: 1.5, trust: 1 }, 'touch'],
    ].map(([ne, nk, de, dk, cost, require, effects, react, cat]) => ({
        name: t(ne, nk), desc: t(de, dk), cost: cost * COST_MULT, require, effects, react: react || {}, cat,
        ...(en ? { name_ko: nk, desc_ko: dk } : {}),
    }));
    const ms = [
        ['affection', 50, 'Their heart begins to open', '마음이 열리기 시작했다'],
        ['affection', 80, 'Someone special', '특별한 사람이 되었다'],
        ['trust', 70, 'Someone to trust with their back', '등을 맡길 수 있는 사이'],
    ].map(([stat, at, te, tk]) => ({ stat, at, title: t(te, tk), ...(en ? { title_ko: tk } : {}) }));
    return {
        title: t(`Days with ${ch.name}`, `${ch.name}와(과)의 나날`),
        premise: t('Living day by day in the situation described on the card, building a relationship.', '카드에 적힌 상황에서 하루하루 함께 지내며 관계를 쌓는다.'),
        playerRole: t('Someone who spends time with them', '함께 지내는 사람'),
        ...(en ? { title_ko: `${ch.name}와(과)의 나날`, premise_ko: '카드에 적힌 상황에서 하루하루 함께 지내며 관계를 쌓는다.', playerRole_ko: '함께 지내는 사람' } : {}),
        mode: 'free',
        dayLimit: 30,
        stats, talents: [], commands: cmds, milestones: ms,
    };
}

// AI가 준 판(또는 직접 고친 판)을 검사·보정
// 명령이 바꾸는 캐릭터 상태: bound(true/false), clean('self' 스스로 씻음 / 'full' 씻겨줌), clothes(true 갈아입음)
function normCond(c) {
    if (!c || typeof c !== 'object') return {};
    const o = {};
    if (typeof c.bound === 'boolean') o.bound = c.bound;
    if (typeof c.full === 'boolean') o.full = c.full;
    if (typeof c.gag === 'boolean') o.gag = c.gag;
    if (c.snack === true) o.snack = true;
    if (c.tidy === true) o.tidy = true;
    if (c.clean === 'self' || c.clean === 'full') o.clean = c.clean;
    if (c.clothes === true) o.clothes = true;
    if (c.feed === true) o.feed = true;
    return Object.keys(o).length ? { cond: o } : {};
}

function normalizeBoard(raw, ch, lang = 'ko', modeHint = 'free') {
    const b = (raw && typeof raw === 'object') ? raw : {};
    const mode = b.mode === 'confine' || b.mode === 'free' ? b.mode : modeHint;
    const base = defaultTemplate(ch, lang, mode);
    const str = (v, n) => String(v ?? '').slice(0, n);
    const koOpt = (src, key, n) => (src && src[`${key}_ko`] ? { [`${key}_ko`]: str(src[`${key}_ko`], n) } : {});
    const out = {
        mode,
        title: str(b.title || base.title, 60), ...koOpt(b, 'title', 60),
        premise: str(b.premise || base.premise, 800), ...koOpt(b, 'premise', 800),
        playerRole: str(b.playerRole || base.playerRole, 120), ...koOpt(b, 'playerRole', 120),
        ...(b.charBrief ? { charBrief: str(b.charBrief, 4000) } : {}),
        ...(b.noRelation ? { noRelation: true } : {}),
        ...(Number.isFinite(+b.cmdVer) ? { cmdVer: +b.cmdVer } : {}),
        ...(Number.isFinite(+b.costVer) ? { costVer: +b.costVer } : {}),
        dayLimit: Number.isFinite(+b.dayLimit) ? clamp(Math.round(+b.dayLimit), 0, 365) : base.dayLimit,
        stats: [], talents: [], commands: [], milestones: [],
    };
    const cleanLevel = (x) => String(x).replace(/^\s*\d+\s*[~\-–]\s*\d+\s*[:：)]?\s*/, '').slice(0, 40);
    const ids = new Set();
    for (const s of (Array.isArray(b.stats) ? b.stats : []).slice(0, 8)) {
        if (!s || !s.name) continue;
        let id = String(s.id || s.name).trim() || `s${ids.size}`;
        while (ids.has(id)) id += '_';
        ids.add(id);
        const levels = Array.isArray(s.levels) && s.levels.length >= 2 ? s.levels.slice(0, 6).map(cleanLevel) : ['Very low', 'Low', 'Medium', 'High', 'Very high'];
        const levelsKo = Array.isArray(s.levels_ko) && s.levels_ko.length === levels.length ? s.levels_ko.map(cleanLevel) : null;
        const st = {
            id, name: str(s.name, 16), ...koOpt(s, 'name', 16),
            start: 0, levels, ...(levelsKo ? { levels_ko: levelsKo } : {}),
            negative: !!s.negative, desc: str(s.desc, 160), ...koOpt(s, 'desc', 160),
        };
        if (Number.isFinite(+s.min) && s.min !== null && s.min !== '') {
            // 이미 바닥값이 정해진 수치(직접 고친 판 등)는 그대로
            st.min = clamp(Math.round(+s.min), -100, 0);
            st.start = clamp(Math.round(num(s.start, 0)), st.min, 100);
        } else if (!st.negative && isAffectionStat(st)) {
            // 호감 계열: -100~100, 처음엔 카드와 상관없이 -10~10 사이에서 시작 (처음부터 쉬운 캐릭터 방지)
            st.min = -100;
            st.start = Math.round(rand(-10, 10));
        } else {
            st.start = clamp(Math.round(num(s.start, 0)), 0, 100);
        }
        out.stats.push(st);
    }
    if (out.stats.length < 2) out.stats = base.stats;
    if (mode === 'confine') {
        // 감금 모드에는 탈출 의지·방 보안 수치가 꼭 있어야 함
        for (const need of ['escape', 'security']) {
            if (!out.stats.some((s) => s.id === need)) out.stats.push(base.stats.find((s) => s.id === need));
        }
        out.escape = { stat: 'escape', guard: 'security' };
    }
    const statIds = new Set(out.stats.map((s) => s.id));
    const byName = Object.fromEntries(out.stats.flatMap((s) => [[s.name, s.id], ...(s.name_ko ? [[s.name_ko, s.id]] : [])]));
    const fixMap = (m, lo, hi) => {
        const r = {};
        for (const [k, v] of Object.entries(m && typeof m === 'object' ? m : {})) {
            const id = statIds.has(k) ? k : byName[k];
            if (id && Number.isFinite(+v)) r[id] = clamp(+v, lo, hi);
        }
        return r;
    };
    for (const t of (Array.isArray(b.talents) ? b.talents : []).slice(0, 8)) {
        if (!t || !t.name) continue;
        out.talents.push({ name: str(t.name, 24), ...koOpt(t, 'name', 24), desc: str(t.desc, 160), ...koOpt(t, 'desc', 160), mult: fixMap(t.mult || t.effects, 0.2, 3) });
    }
    for (const c of (Array.isArray(b.commands) ? b.commands : []).slice(0, 60)) {
        if (!c || !c.name) continue;
        const effects = fixMap(c.effects, -30, 30);
        if (!Object.keys(effects).length) continue;
        out.commands.push({ name: str(c.name, 24), ...koOpt(c, 'name', 24), desc: str(c.desc, 140), ...koOpt(c, 'desc', 140), cost: clamp(Math.round(num(c.cost, 10)), 0, 100), require: fixMap(c.require, 0, 100), effects, react: fixMap(c.react, -3, 3), force: !!c.force, cat: catOf(c), ...normCond(c.cond), ...(c.tool ? { tool: str(c.tool, 40) } : {}), ...(c.pain !== undefined || PAIN_OF[c.name] ? { pain: clamp(Math.round(num(c.pain ?? PAIN_OF[c.name], 0)), 0, 100) } : {}) });
    }
    if (out.commands.length < 1) out.commands = base.commands.filter((c) => Object.keys(c.effects).every((k) => statIds.has(k)));
    for (const m of (Array.isArray(b.milestones) ? b.milestones : []).slice(0, 12)) {
        const id = statIds.has(m?.stat) ? m.stat : byName[m?.stat];
        if (!id || !m.title) continue;
        const tal = m.talent && typeof m.talent === 'object'
            ? { name: str(m.talent.name || m.title, 24), ...koOpt(m.talent, 'name', 24), desc: str(m.talent.desc, 160), ...koOpt(m.talent, 'desc', 160), mult: fixMap(m.talent.mult, 0.2, 3) }
            : null;
        out.milestones.push({ stat: id, at: clamp(Math.round(num(m.at, 50)), 1, 100), title: str(m.title, 60), ...koOpt(m, 'title', 60), talent: tal });
    }
    return out;
}

function newGame(ch, board, lang, personaId) {
    const values = {};
    for (const s of board.stats) values[s.id] = s.start;
    return {
        v: 2, charName: ch.name, avatar: ch.avatar, board, values, lang, persona: personaId,
        day: 1, slot: 0, stamina: 100, maxStamina: 100,
        reached: [], log: [], memory: '', ended: false, created: Date.now(),
    };
}

// ───────────────────────── 게임 진행 ─────────────────────────
// 수치를 0~100 비율로 (바닥값이 -100인 수치도 같은 기준으로 비교)
function pct(stat, v) { const lo = smin(stat); return ((v - lo) / (100 - lo)) * 100; }
function normVal(g, id) { const s = g.board.stats.find((x) => x.id === id); return s ? pct(s, g.values[id] ?? smin(s)) : (g.values[id] ?? 0); }

function levelIndex(stat, v) {
    const n = stat.levels.length;
    return clamp(Math.floor((pct(stat, v) / 100.0001) * n), 0, n - 1);
}
const statLevel = (stat, v) => stat.levels[levelIndex(stat, v)];          // AI용
const statLevelKo = (stat, v) => koLevels(stat)[levelIndex(stat, v)];     // 화면용

function allTalents(g) {
    const extra = g.reached.map((k) => g.board.milestones.find((m) => `${m.stat}@${m.at}` === k)?.talent).filter(Boolean);
    return [...g.board.talents, ...extra];
}

function statusBlock(g) {
    const lines = g.board.stats.map((s) => `- ${s.name}: ${g.values[s.id]}${smin(s) < 0 ? ` (scale ${smin(s)} to 100)` : '/100'} (${statLevel(s, g.values[s.id])})${s.negative ? ' [higher is worse]' : ''}`);
    const t = allTalents(g).map((x) => `${x.name}${x.desc ? ` (${x.desc})` : ''}`).join(', ');
    return `${lines.join('\n')}${t ? `\n- Traits: ${t}` : ''}`;
}

// ── 캐릭터 상태 (옷 · 결박 · 청결 · 체력) — 장면이 이어지도록 AI에 같이 보낸다 ──
const DIRT_PER_DAY = 20;
const HUNGER_PER_DAY = 20; // 밤마다 쌓임 + 행동마다 3~5. 식사하면 0
// 배고픔 50 이상이면 체력이 더 듦: 50~59 +5%, 60~69 +10% … 100 +30%
function hungerMult(g) {
    const h = g?.cond?.hunger ?? 0;
    return g?.board?.mode === 'confine' && h >= 50 ? 1 + (Math.floor((h - 50) / 10) + 1) * 0.05 : 1;
}
function hungerLevel(h, en) {
    const i = h < 20 ? 0 : h < 50 ? 1 : h < 75 ? 2 : 3;
    return (en ? ['Full', 'A little peckish', 'Hungry', 'Starving'] : ['없음', '출출함', '배고픔', '굶주림'])[i];
}
function charName(g) { return g.charName || 'the character'; }
function condOf(g) {
    if (!g.cond) g.cond = { outfit: '', outfit_ko: '', bound: false, dirt: 0 };
    if (!Number.isFinite(g.cond.hunger)) g.cond.hunger = 0;
    return g.cond;
}
function dirtLevel(d, en) {
    const i = d < 20 ? 0 : d < 45 ? 1 : d < 70 ? 2 : 3;
    return (en ? ['Clean', 'A little grubby', 'Dirty', 'Filthy'] : ['깨끗함', '조금 꼬질함', '지저분함', '더러움'])[i];
}
function energyLevel(g, en) {
    const r = g.stamina / g.maxStamina;
    const i = r >= 0.7 ? 0 : r >= 0.4 ? 1 : r >= 0.15 ? 2 : 3;
    return (en ? ['Rested', 'A bit tired', 'Tired', 'Exhausted'] : ['쌩쌩함', '조금 지침', '지침', '녹초'])[i];
}
function condBlock(g) {
    const c = condOf(g), confine = g.board.mode === 'confine';
    const name = charName(g);
    return [
        `- ${name}'s energy: ${g.stamina}/${g.maxStamina} (${energyLevel(g, true)})`,
        `- Wearing: ${c.outfit || '(not described yet — decide something fitting and keep it)'}`,
        c.full ? `- Body: FULLY RESTRAINED — wrists AND ankles tied; ${name} can barely move at all, cannot walk, stand up, push away or fight back.` : '',
        c.gag ? `- Mouth: GAGGED — ${name} cannot speak clearly; only muffled sounds. Their dialogue must be muffled noises, eyes and body language until the gag is removed.` : '',
        confine || c.bound ? `- Hands: ${c.bound ? `BOUND — ${name}'s wrists are tied together with rope. ${name} CANNOT grab, grip, push, hit, hold things or use either hand on their own; they can only strain against the rope, twist or move their bound wrists together. This stays true until the player unties them.` : 'free'}` : '',
        confine ? `- Hygiene: ${dirtLevel(c.dirt, true)}${c.dirt >= 45 ? ` (has not washed in a while)` : ''}` : '',
        confine && g.board.temper ? `- Temperament under pressure: ${TEMPERS[g.board.temper]?.en || ''}` : '',
        g.board.warmth ? `- Toward kindness: ${WARMTHS[g.board.warmth]?.en || ''}` : '',
        confine && affTier(g) ? `- Leaning: ${affTier(g) < 0 ? 'clinging to the player out of FEAR — obedient, small and careful not to provoke them; resentment is buried under dread, not gone' : 'starting to lean on the player EMOTIONALLY — they look for the player, soften at kindness and are hurt more deeply by cruelty'}` : '',
        confine ? `- Composure: ${calmOf(g)}/100 (${calmOf(g) <= 0 ? 'completely drained — numb, barely reacting, too exhausted to resist or even cry' : calmOf(g) < 30 ? 'broken down — shaky, close to tears, clinging to any kindness' : calmOf(g) < 60 ? 'rattled — trying to hold it together but cracks show' : 'holding together — still composed enough to think and push back'})` : '',
        confine && painOf(g) >= 10 ? `- Pain: ${painOf(g)}/100 (${painOf(g) >= 60 ? 'in severe pain from being hit — it shows in how they move, breathe and speak' : painOf(g) >= 30 ? 'hurting from being hit; bruises and soreness' : 'a little sore'})` : '',
        confine && marksText(g) ? `- Lasting marks left by these days: ${Object.entries(MARKS).filter(([id]) => markOf(g, id)).map(([id]) => `${{ pain: 'pain (their body remembers being hurt and flinches at raised hands)', submit: 'submission (something in them has given in)', hate: 'resentment (a grudge that hardens them against the player)' }[id]} LV${markOf(g, id)}/3`).join('; ')}` : '',
        confine ? `- Used to the player's touch: ${famOf(g)}/100${famOf(g) >= 40 ? ' (their body no longer flinches away from it as before, even if their heart has not caught up)' : ''}` : '',
        escapeSigns(g) ? `- ${name} is quietly getting ready to try escaping soon: show small signs of it in the scene (eyeing the lock or the window, testing the door when they think no one notices, memorising the player's routine) without actually attempting it yet.` : '',
        confine ? `- Hunger: ${hungerLevel(c.hunger, true)}${c.hunger >= 50 ? ' (has not eaten in a while — weaker and more irritable)' : ''}` : '',
    ].filter(Boolean).join('\n');
}
function applyCond(g, cond, refused) {
    if (!cond) return;
    const c = condOf(g);
    if (typeof cond.bound === 'boolean' && (!refused || cond.bound === false)) c.bound = cond.bound;
    if (typeof cond.full === 'boolean' && (!refused || cond.full === false)) c.full = cond.full;
    if (c.full) c.bound = true;
    if (!c.bound) c.full = false;
    if (typeof cond.gag === 'boolean' && (!refused || cond.gag === false)) c.gag = cond.gag;
    if (refused) return;
    if (cond.clean) c.dirt = cond.clean === 'full' ? 0 : Math.min(c.dirt, 5);
    // 먹으면 기운이 남: 배고팠던 만큼 체력 회복 (식사 최대 +10, 간식 최대 +5). 배부를 때 또 먹이면 회복 없음
    const eat = cond.feed ? Math.min(10, Math.floor(c.hunger / 5)) : cond.snack ? Math.min(5, Math.floor(Math.min(c.hunger, 30) / 6)) : 0;
    if (eat > 0 && Number.isFinite(g.stamina)) g.stamina = Math.min(g.maxStamina || 100, g.stamina + eat);
    if (cond.feed) c.hunger = 0;
    if (cond.snack) c.hunger = Math.max(0, c.hunger - 30);
    if (cond.tidy) c.dirt = Math.max(0, c.dirt - 20);
    if (cond.clothes) { c.outfit = 'a clean change of clothes the player just brought (describe it)'; c.outfit_ko = '플레이어가 가져온 깨끗한 옷'; }
    return eat;
}
function condSide(g) {
    const c = condOf(g), confine = g.board.mode === 'confine';
    const rows = [
        ['옷', c.outfit_ko || c.outfit || '아직 모름'],
        confine || c.bound ? ['결박', c.full ? '완전 결박' : c.bound ? '손 묶임' : '없음'] : null,
        c.gag ? ['입', '재갈'] : null,
        confine ? ['청결', dirtLevel(c.dirt, false)] : null,
        confine ? ['배고픔', hungerLevel(c.hunger, false)] : null,
        confine && affTier(g) ? ['기댐', AFF_TIER_KO[affTier(g)]] : null,
        confine ? ['평정심', `${calmLevel(calmOf(g))} ${calmOf(g)}`] : null,
        confine ? ['고통', `${painLevel(painOf(g))} ${painOf(g)}`] : null,
        confine ? ['스킨십', `${famLevel(famOf(g))} ${famOf(g)}`] : null,
        confine && marksText(g) ? ['각인', marksText(g)] : null,
        g.board.temper || g.board.warmth ? ['성향', [confine && g.board.temper ? TEMPERS[g.board.temper]?.ko : '', g.board.warmth ? WARMTHS[g.board.warmth]?.ko : ''].filter(Boolean).join(' · ')] : null,
    ].filter(Boolean);
    return `<div class="tdc-cond"><div class="tdc-cond-h">현재 상황</div>${rows.map(([k, v]) => `<div><span>${k}</span><b class="${(k === '결박' && c.bound) || k === '입' ? 'warn' : k === '청결' && c.dirt >= 45 ? 'warn' : k === '배고픔' && c.hunger >= 50 ? 'warn' : k === '고통' && (c.pain || 0) >= 30 ? 'warn' : k === '각인' ? 'warn' : k === '평정심' && calmOf(g) < 30 ? 'warn' : ''}">${esc(v)}</b></div>`).join('')}</div>`;
}

function applyDeltas(g, deltas) {
    const changes = [];
    for (const [id, d] of Object.entries(deltas)) {
        if (!(id in g.values) || !d) continue;
        const before = g.values[id];
        const st = g.board.stats.find((x) => x.id === id);
        const after = clamp(before + d, smin(st), 100);
        g.values[id] = after;
        if (after !== before) changes.push({ id, before, after });
    }
    const events = [];
    for (const m of g.board.milestones) {
        const key = `${m.stat}@${m.at}`;
        if (!g.reached.includes(key) && g.values[m.stat] >= m.at) {
            g.reached.push(key);
            events.push(m);
        }
    }
    return { changes, events };
}

// ───────── 수치끼리 주고받기 (era식 연동) ─────────
// 행동 하나의 직접 효과 말고, 지금 상태에 따라 다른 수치가 같이 흔들린다.
const has = (g, id) => id in g.values;
const val = (g, id) => g.values[id] ?? 0;
function spicyLocked(c) { return !!c && !store().spicy && (isViolent(c) || catOf(c) === 'touch'); } // [😎] 코드를 넣기 전엔 폭력·스킨십 버튼이 없음
function isViolent(cmd) { return !!cmd?.force && (cmd.effects?.fear ?? 0) >= 7 && (cmd.effects?.affection ?? 0) < 0; }
function isKind(cmd) { return !!cmd && !cmd.force && ((cmd.effects?.affection ?? 0) > 0 || (cmd.effects?.comfort ?? 0) > 0); }
function addD(d, id, n) { d[id] = (d[id] || 0) + n; }
// 연동으로 오르는 좋은 수치(체념·호감 등)도 높을수록 덜 오름
function damp(g, d) {
    for (const id of Object.keys(d)) {
        const st = g.board.stats.find((x) => x.id === id);
        if (st && !st.negative && d[id] > 0) d[id] = Math.max(1, Math.round(d[id] * (1 - Math.max(0, val(g, id)) / 160)));
    }
}

// ───────── 성향: 위협·폭력에 어떻게 반응하는지 (캐릭터마다 다름) ─────────
const TEMPERS = {
    defiant: { ko: '반항적', en: 'Defiant — threats and violence make them angrier and MORE determined to get out; they fight back with words or glares rather than cowering.' },
    timid: { ko: '겁많음', en: 'Timid — threats and violence frighten them badly and crush their will to escape.' },
    stoic: { ko: '침착함', en: 'Stoic — they take threats with a cold face; fear builds slowly, and their plans do not change much.' },
    normal: { ko: '보통', en: 'Ordinary — threats scare them, but they still look for a way out.' },
};
// 마음 여는 정도: 다정한 행동으로 호감이 얼마나 쉽게 오르는지
const WARMTHS = {
    cold: { ko: '쌀쌀함', en: 'Cold — slow to warm up; kindness barely shows on the surface at first.', mult: 0.6 },
    wary: { ko: '조심스러움', en: 'Guarded — warms up gradually, testing whether the kindness is real.', mult: 0.8 },
    normal: { ko: '보통', en: 'Ordinary — responds to kindness at a normal pace.', mult: 1 },
    soft: { ko: '정 많음', en: 'Soft-hearted — easily moved by kindness, even from someone they should not trust.', mult: 1.3 },
};
// 성향·마음 여는 정도를 카드에서 한 번 판정 (짧은 AI 호출 하나)
async function ensureTraits(g, ch) {
    const confine = g.board.mode === 'confine';
    if (g.board.warmth && (!confine || g.board.temper)) return;
    busy = true; render();
    let t = 'normal', w = 'normal';
    try {
        const out = await ai('You classify a fictional character. Output only the two words asked for.',
            `[Character]\n${charSheet(g, ch, personaOf(g))}\n\n${confine ? 'The character is being held captive by the player.' : 'The character spends day-to-day time with the player.'} Based on their personality:\n1) Reaction to threats and physical intimidation — DEFIANT (angrier, resists harder, wants out more) / TIMID (scared, gives in) / STOIC (cold and composed) / NORMAL (scared but still looks for a way out)\n2) How easily kindness wins them over — COLD (very slow) / WARY (gradual) / NORMAL / SOFT (easily moved)\nReply with exactly two words, e.g. "DEFIANT WARY".`, 400);
        const up = String(out || '').toUpperCase();
        const m1 = up.match(/DEFIANT|TIMID|STOIC/); if (m1) t = m1[0].toLowerCase();
        const m2 = up.match(/COLD|WARY|SOFT/); if (m2) w = m2[0].toLowerCase();
    } catch (err) { console.warn('[10일 챌린지] 성향 판정 실패 — 보통으로', err); }
    if (confine && !g.board.temper) { g.board.temper = t; g.board.temperAuto = t; }
    if (!g.board.warmth) { g.board.warmth = w; g.board.warmthAuto = w; }
    busy = false; persist(g);
}

// 다정한 행동의 호감 효과 조정: 마음 여는 정도 · 경계 · 같은 행동 반복 · 돌봄 상태
function kindShift(g, cmd, deltas, refused) {
    const notes = [];
    const used = (g.used ||= {})[cmd.name] || 0;
    g.used[cmd.name] = used + 1;
    // 같은 행동을 하루에 반복하면 (다정하든 무섭든) 효과가 줄어듦. 방 보안은 그대로
    const rk = used === 1 ? 0.6 : used >= 2 ? 0.3 : 1;
    if (rk < 1 && !refused) {
        for (const id of Object.keys(deltas)) if (id !== g.board.escape?.guard && deltas[id]) deltas[id] = Math.round(deltas[id] * rk) || Math.sign(deltas[id]);
        notes.push(used === 1 ? '오늘 두 번째라 덜함' : '같은 걸 또 해서 무뎌짐');
    }
    if (g.board.mode === 'confine') dayStartSnap(g);
    if (g.board.mode === 'confine' && !refused) {
        const mp = markOf(g, 'pain'), ms = markOf(g, 'submit'), mh = markOf(g, 'hate');
        const up = (id, k) => { if (deltas[id] > 0 && k !== 1) deltas[id] = Math.round(deltas[id] * k) || 1; };
        if (isViolent(cmd) && mp) up('fear', 1 + 0.15 * mp); // 아픔을 기억하는 몸
        const cv = calmOf(g);
        if (cmd.force && (cmd.effects?.fear ?? 0) > 0 && cv >= 70) { // 아직 버틸 힘이 있음
            for (const id of ['fear', 'resignation']) if (deltas[id] > 0) deltas[id] = Math.round(deltas[id] * 0.75) || 1;
            notes.push('평정심으로 버팀');
        }
        // 심신이 흔들릴수록 공포·체념이 잘 스며듦: 흔들림 ×1.1 · 무너짐 ×1.25/×1.4 · 탈진 ×1.4/×1.6
        if (cv <= 0) { up('fear', 1.4); up('resignation', 1.6); notes.push('탈진해서 버틸 힘이 없음'); }
        else if (cv < 30) { up('fear', 1.25); up('resignation', 1.4); }
        else if (cv < 60) { up('fear', 1.1); up('resignation', 1.1); }
        if (painOf(g) >= 45) up('resignation', 1.2); // 아픈 몸은 쉽게 꺾임
        if (ms) up('resignation', 1 + 0.15 * ms);
        if (mh) up('wariness', 1 + 0.1 * mh);
        // 공포·경계는 한 번에 쉽게 안 풀림: 내려가는 폭 ×0.6, 공포는 경계가 높을수록 덜 풀림 (경계 100 → 추가 ×0.5)
        if (deltas.fear < 0) deltas.fear = Math.round(deltas.fear * FEAR_EASE * (1 - val(g, 'wariness') / 200)) || -1;
        if (deltas.wariness < 0) deltas.wariness = Math.round(deltas.wariness * FEAR_EASE) || -1;
        const at = affTier(g);
        if (at < 0) { // 공포에 기댐: 겁과 체념은 더 깊이, 경계·반감은 덜
            up('fear', 1.2); up('resignation', 1.2);
            if (deltas.wariness > 0) deltas.wariness = Math.round(deltas.wariness * 0.8);
            if (cmd.force && !isViolent(cmd) && deltas.affection < 0) deltas.affection = Math.round(deltas.affection * 1.3); // 애매한 압박은 더 아래로 (관성, 약하게)
            notes.push('공포에 기댐');
        } else if (at > 0 && val(g, 'affection') < HEART_WALL && !cmd.force && !(cmd.effects?.affection) && Math.random() < 0.3) { // 마음에 기댐: 별것 아닌 일에도 조금씩 (관성, 약하게)
            deltas.affection = (deltas.affection || 0) + STEP; notes.push('마음에 기댐');
        }
    }
    if (g.board.mode === 'confine' && !refused) {
        if (cmd.item) g.giftToday = true;
        // 탈출 의지: 다정한 행동이 바깥 생각을 일깨우기도 하지만, 마음이 기울면 오히려 남고 싶어짐
        if (deltas.escape > 0 && !cmd.force) {
            const a = val(g, 'affection');
            if (a >= 30) { deltas.escape = -deltas.escape; notes.push('여기 있어도 괜찮을지도'); }
            else if (a >= 0 || affTier(g) < 0) deltas.escape = Math.round(deltas.escape * 0.5);
        }
    }
    // 스킨십은 사이에 따라 호감이 크게 갈림: 호감 30 미만에서 성공하면 오르는 호감 ×0.5, 거절당하면 깎이는 호감 ×1.5
    // 호감 50 이상(마음의 벽 아래)에서는 오르는 호감 ×1~1.5 (50 → ×1, 60 → ×1.5)
    if (g.board.mode === 'confine' && catOf(cmd) === 'touch' && deltas.affection) {
        const a = val(g, 'affection');
        if (refused && deltas.affection < 0 && a < 30) { deltas.affection = Math.round(deltas.affection * 1.5); notes.push('싫은 손길이라 더 정떨어짐'); }
        else if (!refused && deltas.affection > 0) {
            const tk = a < 30 ? 0.5 : a >= 50 && a < HEART_WALL ? 1 + clamp((a - 50) / (HEART_WALL - 50), 0, 1) * 0.5 : 1; // 벽 위로는 아이템 몫
            if (tk !== 1) { deltas.affection = deltas.affection * tk; if (tk < 1) notes.push('마음이 안 따라와서 덜 와닿음'); }
        }
    }
    if (!isKind(cmd) || refused) return notes;
    let k = WARMTHS[g.board.warmth]?.mult ?? 1;
    // 묶인 채로 받는 스킨십은 거절은 못 해도 마음까지 열리진 않음
    const rk2 = restraintK(g, cmd);
    if (rk2 < 1) {
        k *= rk2 <= 0.2 ? 0.4 : 0.6;
        deltas.wariness = (deltas.wariness || 0) + (has(g, 'wariness') ? 2 * STEP : 0);
        notes.push('묶인 채라 억지로 받아들임');
    }
    // 겁주다 챙기기 통로: 크게 겁먹었던(공포 60+) 상대가 그날 안 때리고 다정하면, 경계를 넘어 매달리게 됨
    const afterFear = g.board.mode === 'confine' && scaredOnce(g) && !(g.violence > 0);
    if (afterFear) {
        k *= 1.4;
        if (val(g, 'affection') < 45) deltas.resignation = (deltas.resignation || 0) + STEP; // 이 사람한테 기댈 수밖에 없음
        notes.push('겁주던 사람의 다정함');
    } else if (has(g, 'wariness')) {
        if (val(g, 'wariness') >= 70) { k *= 0.6; notes.push('경계해서 잘 안 받아들임'); }
        else if (val(g, 'wariness') <= 30) k *= 1.2;
    }
    if (has(g, 'stress') && val(g, 'stress') >= 70) { k *= 0.7; notes.push('예민해서 잘 안 와닿음'); }
    // 체념할수록 다정함에 기대게 됨: 체념 30 → ×1.2, 60 → ×1.4, 90 → ×1.6
    if (g.board.mode === 'confine' && val(g, 'resignation') >= 30) { k *= 1 + val(g, 'resignation') / 150; if (val(g, 'resignation') >= 50) notes.push('체념해서 다정함에 기댐'); }
    if (affTier(g) > 0 && (cmd.item || val(g, 'affection') < HEART_WALL)) { k *= 1.2; notes.push('마음에 기댐'); } // 벽 위로는 아이템만
    // 마음의 벽: 감금 모드에서 호감 70부터는 평범한 행동으로 잘 안 오름 (선물·아이템은 예외)
    if (g.board.mode === 'confine' && !cmd.item && val(g, 'affection') >= HEART_WALL) { k *= 0.03; notes.push('마음의 벽'); }
    // 소수점은 확률로 반올림 (작은 효과가 늘 +1로 올라가 버리지 않게)
    if (g.board.mode === 'confine' && calmOf(g) < 30 && calmOf(g) > 0) { k *= 1.25; notes.push('무너져서 다정함에 기댐'); }
    if (markOf(g, 'hate')) { k *= 1 - 0.07 * markOf(g, 'hate'); notes.push('반발 각인'); } // 원망이 새겨져 다정함이 덜 와닿음
    for (const id of ['affection', 'comfort', 'trust']) if (deltas[id] > 0) deltas[id] = Math.floor(deltas[id] * k + Math.random());
    if (g.board.mode === 'confine' && deltas.affection > 0) {
        const c = condOf(g);
        if (c.hunger < 20 && c.dirt < 20 && !g.caredToday && val(g, 'affection') < HEART_WALL) { deltas.affection += 2; g.caredToday = true; notes.push('보살핌 받는 느낌'); } // 하루 한 번
    }
    g.kindToday = true;
    return notes;
}

// 위협·폭력 버튼의 기본 효과를 성향에 맞게 바꿈
function temperShift(g, deltas) {
    const t = g.board.temper || 'normal';
    const m = (id, k) => { if (deltas[id]) deltas[id] = Math.round(deltas[id] * k) || Math.sign(deltas[id]); };
    if (t === 'defiant') {
        m('fear', 0.5); m('resignation', 0.3);
        if (deltas.escape) deltas.escape = Math.round(deltas.escape * 0.4); // 겁먹어도 잘 포기하진 않음 (대신 여러 번 맞으면 탈출 의지↑ · 밤에 분해서 +2)
        deltas.wariness = (deltas.wariness || 0) + 2;
    } else if (t === 'timid') { m('fear', 1.3); m('escape', 1.2); m('resignation', 1.3); }
    else if (t === 'stoic') { m('fear', 0.6); m('escape', 0.5); m('resignation', 0.7); }
    else m('escape', 0.7);
}

// 공포가 체념으로 바뀌는 정도: 겁많음 1.5 · 보통 1 · 침착함 0.7 · 반항적 0.5
function temperFearK(g) { return { timid: 1.5, stoic: 0.7, defiant: 0.5 }[g.board.temper] ?? 1; }

// 행동 직후 연동: { deltas, notes[] }
function actionDrift(g, cmd, refused) {
    const d = {}, notes = [];
    if (!cmd) return { deltas: d, notes };
    if (g.board.mode === 'confine') {
        g.fearMark = Math.max(g.fearMark || 0, val(g, 'fear'));
        if (!refused || cmd.force) {
            const fe = cmd.effects?.fear ?? 0;
            if (cmd.force && fe > 0) setCalm(g, calmOf(g) - (Math.round(fe * 0.35) + (painOf(g) >= 45 ? 1 : 0)) * STEP); // 위협·폭력·방치·결박
            else if (isKind(cmd) && scaredOnce(g) && val(g, 'fear') >= 20) { // 겁주던 사람이 다정하게 굴면 오히려 마음이 흔들림
                setCalm(g, Math.max(Math.min(calmOf(g), 5), calmOf(g) - 6 * STEP)); notes.push('무섭던 사람의 다정함에 흔들림'); // 무너지게는 해도 탈진까지는 안 감
            } else if (isKind(cmd) && fe < 0) setCalm(g, calmOf(g) + Math.round(-fe * 0.75) * STEP); // 달래기·책·담요 등
        }
        const hurt = cmd.pain ?? PAIN_OF[cmd.name] ?? 0; // 명령 JSON의 pain이 우선
        if (hurt > 0 && !refused) {
            const c = condOf(g), p = painOf(g);
            if (p >= 25) { addD(d, 'fear', 2); notes.push('아픈 데를 또 맞아 겁에 질림'); }
            if (p >= 45 && !['defiant', 'stoic'].includes(g.board.temper)) { addD(d, 'resignation', 1); notes.push('아파서 저항할 힘이 없음'); }
            c.pain = clamp(p + Math.round(hurt * (1 + 0.1 * markOf(g, 'pain'))), 0, 100);
        }
        if (cmd.name === 'Tend to their wounds' && !refused) setCalm(g, calmOf(g) + 5 * STEP); // 돌봐 주면 조금 진정
        if (cmd.name === 'Tend to their wounds' && !refused && painOf(g) > 0) {
            const c = condOf(g);
            if (c.pain >= 30) { addD(d, 'affection', 2); notes.push('아픈 데를 돌봐 줌'); }
            c.pain = Math.max(0, c.pain - 40);
        }
        if (isViolent(cmd)) {
            g.violence = (g.violence || 0) + 1;
            if (val(g, 'affection') >= 40) { addD(d, 'affection', -3); addD(d, 'resignation', 2); notes.push('믿었던 만큼 상처'); }
            if (val(g, 'resignation') >= 60) { addD(d, 'wariness', -2); notes.push('길들여져 덜 경계'); }
            if (g.violence >= (g.board.temper === 'defiant' ? 2 : g.board.temper === 'timid' ? 5 : 3)) { addD(d, 'escape', 3); notes.push('계속 당하자 도망칠 마음'); }
        } else if (isKind(cmd) && !refused) {
            if (val(g, 'fear') >= 50) { addD(d, 'affection', 2); addD(d, 'fear', -2); notes.push('겁먹은 뒤의 다정함'); }
            if ((g.violence || 0) > 0) { addD(d, 'wariness', 1); notes.push('때린 날이라 의심'); }
        }
        if (catOf(cmd) === 'touch' && !refused) {
            const c = condOf(g), f = famOf(g);
            // 비싼(진한) 스킨십일수록, 묶여서 피할 수 없을수록 빨리 익숙해짐. 익숙할수록 더 빨리 (100이면 2배)
            const gain = Math.max(1, Math.round((cmd.cost / 6 + (c.bound ? 1 : 0)) * (1 + f / 100) * STEP));
            c.fam = clamp(f + gain, 0, 100); g.touchedToday = true;
            if (f < 40 && c.fam >= 40) notes.push('손길에 익숙해짐');
            if (f >= 50 && val(g, 'affection') < 40) { addD(d, 'resignation', 1); notes.push('마음보다 몸이 먼저 익숙해짐'); }
        }
        if (refused && val(g, 'fear') >= 70) { addD(d, 'fear', 2); notes.push('거절하고도 겁먹음'); }
        // 공포가 클수록 행동마다 체념으로 바뀜: 공포 80+ → +1, 95+ → +2 (성향 배율)
        const f = val(g, 'fear'), conv = f >= 95 ? 2 : f >= 80 ? 1 : 0;
        if (conv) { addD(d, 'resignation', Math.max(1, Math.round(conv * temperFearK(g)))); if (conv >= 2) notes.push('겁에 질려 체념'); }
        for (const k of Object.keys(d)) if (!(k === 'affection' && d[k] > 0 && val(g, 'affection') >= HEART_WALL)) d[k] *= STEP; // 행동 한 번의 무게 (마음의 벽 위 호감은 그대로)
    } else {
        if (isKind(cmd) && !refused && val(g, 'stress') >= 60) { addD(d, 'comfort', 2); addD(d, 'stress', -2); notes.push('지쳐 있던 차에 위로'); }
        if (refused && has(g, 'stress')) { addD(d, 'stress', 2); notes.push('거절당해 어색함'); }
    }
    for (const k of Object.keys(d)) if (!has(g, k)) delete d[k];
    damp(g, d);
    return { deltas: d, notes };
}

// 밤사이 연동 (하루 마치기 때): { deltas, notes[] }
function nightDrift(g) {
    const d = {}, notes = [];
    if (g.board.mode === 'confine') {
        const c = condOf(g), fed = c.hunger < 50, clean = c.dirt < 45, beaten = (g.violence || 0) > 0;
        if (!beaten) { addD(d, 'fear', fed && clean ? -6 : -3); notes.push('공포가 조금 가라앉음'); }
        if (val(g, 'fear') >= 70) { addD(d, 'escape', -3); notes.push('너무 무서워 엄두를 못 냄'); }
        else if (val(g, 'resignation') < 30 && val(g, 'fear') < 50 && val(g, 'affection') < 30 && val(g, 'wariness') >= 60) { addD(d, 'escape', 3); notes.push('밤새 탈출을 궁리'); }
        // 정이 들수록 떠나고 싶은 마음이 줄어듦: 호감 30+ → -2, 50+ → -4
        if (val(g, 'affection') >= 70) { addD(d, 'escape', -7); notes.push('떠나기 싫어짐'); }
        else if (val(g, 'affection') >= 50) { addD(d, 'escape', -4); notes.push('떠나기 싫어짐'); }
        else if (val(g, 'affection') >= 30) addD(d, 'escape', -2);
        // 안 때리고 챙겨준 날은 마음이 조금 누그러짐
        if (g.kindToday && !beaten) { addD(d, 'escape', -2); if (fed) addD(d, 'wariness', -1); }
        if (g.board.temper === 'defiant' && beaten && val(g, 'resignation') < 50) { addD(d, 'escape', 2); notes.push('분해서 잠을 못 이룸'); }
        // 밤사이 공포 → 체념: 공포 50 → +1, 80 → +2, 100 → +2~3 (성향 배율)
        if (val(g, 'fear') >= 50) { addD(d, 'resignation', Math.max(1, Math.round(((val(g, 'fear') - 40) / 25) * temperFearK(g)))); notes.push('공포가 체념으로'); }
        // 체념이 쌓일수록 탈출 의지가 꺾임: 체념 20마다 -1
        if (val(g, 'resignation') >= 20) addD(d, 'escape', -Math.floor(val(g, 'resignation') / 20));
        if (val(g, 'affection') >= 30) addD(d, 'resignation', 1);
        if (!beaten && fed) addD(d, 'wariness', g.kindToday ? -4 : -2);
        if (c.hunger >= 75 || c.dirt >= 70) { addD(d, 'wariness', 3); addD(d, 'affection', -2); notes.push('방치당했다고 느낌'); }
        if (c.bound) { addD(d, 'fear', 1); addD(d, 'affection', -1); notes.push('묶인 채로 밤을 보냄'); }
        if (painOf(g) >= 35) {
            addD(d, 'affection', -1);
            if (!['defiant', 'stoic'].includes(g.board.temper)) addD(d, 'resignation', 2);
            notes.push('아파서 밤새 웅크림');
        }
        {   // 평정심: 푹 잔 밤은 회복, 굶주림·더러움·결박·고통은 깎음
            let dc = beaten ? 3 : 6;
            if (fed && clean && !c.bound && !beaten) dc += 6;
            if (c.hunger >= 75) dc -= 4;
            if (c.dirt >= 70) dc -= 4;
            if (c.bound) dc -= 4;
            if (painOf(g) >= 35) dc -= 4;
            if (owns('bed')) dc += 3;
            if (scaredOnce(g) && val(g, 'fear') >= 20 && dc > 0) { dc = Math.floor(dc / 3); notes.push('뒤숭숭해서 잠을 설침'); } // 겁주던 사람이 잘해 주니 마음이 더 어지러움
            if (calmOf(g) < 30) { addD(d, 'resignation', 1); notes.push('마음이 무너져 체념'); }
            setCalm(g, calmOf(g) + dc - Math.ceil((g.day || 1) / 3)); // 갇혀 있는 하루하루가 조금씩 깎음
        }
        if (c.pain) c.pain = Math.max(0, c.pain - PAIN_NIGHT);
        if (!g.touchedToday && c.fam > 0) c.fam = Math.max(0, c.fam - 3);
        g.touchedToday = false;
        if (owns('bed')) { addD(d, 'fear', -1); addD(d, 'wariness', -3); addD(d, 'affection', 2); notes.push('푹신한 침대에서 잠'); }
    } else {
        addD(d, 'stress', -5);
        if (val(g, 'stress') >= 60) { addD(d, 'comfort', -2); notes.push('스트레스가 쌓여 날카로움'); }
        if (val(g, 'affection') >= 50 && val(g, 'comfort') >= 40) { addD(d, 'trust', 1); notes.push('함께 있는 게 익숙해짐'); }
    }
    if (!g.kindToday && val(g, 'affection') > 10) { addD(d, 'affection', -1); notes.push('하루 종일 다정함이 없었음'); }
    if (g.board.mode === 'confine') {
        const ms = markOf(g, 'submit'), mh = markOf(g, 'hate');
        if (ms) addD(d, 'escape', -ms);
        if (mh >= 2) { addD(d, 'escape', mh - 1); notes.push('반발 각인이 쑤심'); }
        // 오늘 하루 흔들린 만큼 각인 판정
        const s0 = dayStartSnap(g), v = (id) => val(g, id);
        const today = {
            pain: painOf(g),
            submit: v('resignation') - (s0.resignation ?? 0),
            hate: ((s0.affection ?? 0) - v('affection')) + (v('wariness') - (s0.wariness ?? 0)),
        };
        g.marks ||= {};
        const t = g.board.temper;
        // 반발 각인 풀기: 안 때리고 다정했고 잘 먹고 깨끗했던 날이 쌓이면 한 단계씩 풀림. 사과·선물을 한 날은 더 빨리
        if (g.marks.hate) {
            if (g.violence > 0 || today.hate >= 10) g.forgive = 0; // 또 상처받음
            else if (g.kindToday && condOf(g).hunger < 75 && condOf(g).dirt < 70) {
                const used = Object.keys(g.used || {});
                const extra = (used.includes('Apologize') ? 1 : 0) + (g.giftToday ? 1 : 0);
                g.forgive = (g.forgive || 0) + 1 + extra;
                if (g.forgive >= HATE_FORGIVE) {
                    g.marks.hate--; g.forgive = 0;
                    notes.push(g.marks.hate ? `반발 각인이 조금 풀림 (LV${g.marks.hate})` : '반발 각인이 풀림');
                } else notes.push(`응어리가 풀리는 중 (${g.forgive}/${HATE_FORGIVE})`);
            }
        }
        for (const [id, m] of Object.entries(MARKS)) {
            const k = id === 'submit' && t === 'timid' ? 0.8 : 1; // 겁많음은 굴복이 잘 새겨짐 (반항적은 원래 경계가 더 올라 반발이 저절로 잘 새겨짐)
            let lv = 0;
            m.at.forEach((x, i) => { if (today[id] >= x * k) lv = i + 1; });
            if (lv > (g.marks[id] || 0)) {
                g.marks[id] = lv;
                notes.push(`${m.ko} 각인 LV${lv}`);
                // era: 고통 각인 LV2부터 한 번씩 꺾임 (반항적·침착함은 꺾이지 않음)
                if (id === 'pain' && lv >= 2 && !['defiant', 'stoic'].includes(t)) addD(d, 'resignation', 4);
            }
        }
    }
    const at = affTier(g);
    if (g.board.mode === 'confine' && (g.affTier ?? 0) !== at) notes.push(at < 0 ? '공포에 기대기 시작함' : at > 0 ? '마음을 기대기 시작함' : (g.affTier < 0 ? '공포에서 조금 벗어남' : '마음이 다시 멀어짐'));
    g.affTier = at;
    g.dayStart = null;
    g.violence = 0; g.used = {}; g.giftToday = false; g.kindToday = false; g.caredToday = false;
    for (const k of Object.keys(d)) if (!has(g, k) || !d[k]) delete d[k];
    damp(g, d);
    return { deltas: d, notes };
}

// 같은 수치가 두 번 바뀌면 처음 값 → 마지막 값으로 합침
function mergeChanges(a, b) {
    const out = a.map((x) => ({ ...x }));
    for (const x of b) { const y = out.find((z) => z.id === x.id); if (y) y.after = x.after; else out.push({ ...x }); }
    return out.filter((x) => x.after !== x.before);
}

// 명령이 지금 수치에서 얼마나 먹히는지: score -50(전혀 안 먹힘) ~ +50(아주 잘 먹힘)
function reactScore(g, cmd) {
    const guard = g.board.escape?.guard;
    const react = Object.entries(cmd.react || {}).filter(([id, w]) => id in g.values && w);
    if (react.length) {
        const wsum = react.reduce((a, [, w]) => a + Math.abs(w), 0);
        return react.reduce((a, [id, w]) => a + w * (normVal(g, id) - 50), 0) / wsum;
    }
    // 강제 명령인데 참고 수치가 없으면(문단속처럼 플레이어 혼자 하는 일) 반응 보통
    if (cmd.force) return 0;
    // react가 없는 판(예전 판 등): 좋은 수치 평균 - 나쁜 수치 평균으로 전체 분위기를 봄
    const st = g.board.stats.filter((x) => x.id !== guard);
    const avg = (arr) => (arr.length ? arr.reduce((a, x) => a + normVal(g, x.id), 0) / arr.length : 0);
    const pos = st.filter((x) => !x.negative), neg = st.filter((x) => x.negative);
    return clamp((avg(pos) - avg(neg)) / 2, -50, 50);
}

// 거절·대성공 확률과 효과 배율
// 결박 중 스킨십: 몸으로 밀어낼 수 없어서 거절이 줄어듦 (잠긴 것도 포함)
// 손 묶임 -50% · 완전 결박 -80% · 키스는 결박과 상관없고 재갈일 때만 -50%
function restraintK(g, cmd) {
    const c = g.cond;
    if (!c || g.board.mode !== 'confine' || !cmd?.name || catOf(cmd) !== 'touch') return 1;
    if (cmd.name === 'Kiss') return c.gag ? 0.5 : 1;
    return c.full ? 0.2 : c.bound ? 0.5 : 1;
}

// 스킨십 익숙함 (era의 육체 친밀 같은 것): 0~100. 스킨십이 성공할수록 쌓이고, 호감과 따로 거절을 줄여 줌
// 익숙함 100 → 스킨십 거절 -60%, 잠금(호감 부족)도 최대 40만큼 메워 줌
function famOf(g) { return g.board.mode === 'confine' ? clamp(Math.round(condOf(g).fam || 0), 0, 100) : 0; }
function famK(g, cmd) {
    if (g.board.mode !== 'confine' || catOf(cmd) !== 'touch') return 1;
    const scared = scaredOnce(g) && val(g, 'fear') >= 30 ? 0.7 : 1; // 겁먹었던 상대라 세게 밀어내지 못함
    return (1 - famOf(g) * 0.006) * scared;
}
function famLevel(f) { return f < 15 ? '낯섦' : f < 40 ? '조금 익숙함' : f < 70 ? '익숙함' : '몸이 기억함'; }

function commandOdds(g, cmd) {
    const score = reactScore(g, cmd);
    let shortfall = 0;
    for (const [id, min] of Object.entries(cmd.require || {})) shortfall += Math.max(0, min - (g.values[id] ?? 0));
    if (shortfall > 0 && g.board.mode === 'confine' && catOf(cmd) === 'touch') {
        shortfall = Math.max(0, shortfall - famOf(g) * 0.3); // 몸이 익숙하면 호감이 모자라도 받아들임
        if (scaredOnce(g)) shortfall = Math.max(0, shortfall - val(g, 'resignation') * 0.5); // 겁먹고 체념한 상대는 거부하지 못함
    }
    const lockRefuse = shortfall > 0 ? clamp(0.3 + shortfall / 40, 0.3, 0.95) : 0;
    let moodRefuse = cmd.force ? 0 : clamp(0.12 - score / 130, 0, 0.6);
    if (moodRefuse && g.board.mode === 'confine' && scaredOnce(g)) moodRefuse *= (1 - clamp(val(g, 'fear'), 0, 100) / 200) * (calmOf(g) < 30 ? 0.8 : 1); // 한 번 크게 겁먹은 상대는 무서워서 잘 못 뿌리침
    if (moodRefuse && affTier(g) > 0) moodRefuse *= 0.7; // 마음에 기댄 상대는 잘 받아줌
    const markK = g.board.mode === 'confine' ? (1 - 0.1 * markOf(g, 'submit')) : 1;
    const refuse = clamp((1 - (1 - lockRefuse) * (1 - moodRefuse)) * markK, 0, 0.97) * restraintK(g, cmd) * famK(g, cmd) * (cmd.item ? 0.5 : 1); // 선물은 잘 받아줌
    const crit = clamp(0.05 + score / 300, 0.02, 0.22);
    const mult = clamp(1 + score / 100, 0.6, 1.5);
    return { score, refuse, crit, mult };
}

function talentMults(g) {
    const mult = {};
    for (const t of allTalents(g)) for (const [id, m] of Object.entries(t.mult || {})) mult[id] = (mult[id] ?? 1) * m;
    return mult;
}

// 단서 보기: 성공했을 때 각 수치가 얼마나 움직일지 (대성공 제외 범위). rollCommand와 같은 계산.
function expectRange(g, cmd, odds = commandOdds(g, cmd)) {
    const mult = talentMults(g);
    const negIds = new Set(g.board.stats.filter((s) => s.negative).map((s) => s.id));
    return Object.entries(cmd.effects || {}).map(([id, base]) => {
        const react = id === g.board.escape?.guard ? 1 : odds.mult;
        const one = (r) => {
            let d = base * (mult[id] ?? 1) * react * r;
            if (id !== g.board.escape?.guard && !cmd.item) d *= (g.board.mode === 'confine' ? PACE : 0.5) * (id === 'resignation' ? 0.7 : id === 'affection' && d > 0 ? AFF_UP : 1); // 10일 동안 천천히 쌓이도록 전체 속도 (체념은 더 천천히). 아이템은 그대로
            if (d > 0 && !negIds.has(id)) d *= 1 - Math.max(0, g.values[id] ?? 0) / 160;
            else if (d > 0 && negIds.has(id) && id !== g.board.escape?.guard) d *= 1 - Math.max(0, g.values[id] ?? 0) / 150; // 공포 같은 것도 끝으로 갈수록 덜 오름
            return Math.round(d) || Math.sign(base);
        };
        const a = one(0.7), b = one(1.3);
        const lo = Math.min(a, b), hi = Math.max(a, b);
        const sg = (v) => (v > 0 ? `+${v}` : `${v}`);
        return `${statKoName(g.board, id)}${lo === hi ? sg(lo) : `${sg(lo)}~${hi > 0 ? hi : hi}`}`;
    }).join(' ');
}

function rollCommand(g, cmd) {
    const odds = commandOdds(g, cmd);
    const refused = Math.random() < odds.refuse;
    const crit = !refused && Math.random() < odds.crit;
    const mult = talentMults(g);
    const deltas = {};
    const negIds = new Set(g.board.stats.filter((s) => s.negative).map((s) => s.id));
    if (refused) {
        // 거절: 좋은 수치는 조금 깎이고, 나쁜 수치는 오른다 (거부감이 클수록 더)
        const bad = 1 + Math.max(0, -odds.score) / 50;
        for (const s of g.board.stats) {
            if (s.id === g.board.escape?.guard) continue;
            if (s.id === g.board.escape?.stat) continue; // 거절했다고 탈출 의지가 오르진 않음
            // 거절의 뒤끝은 작게 (초반에 거절 → 경계↑ → 또 거절로 빠지는 악순환 방지)
            if (negIds.has(s.id)) deltas[s.id] = Math.round(rand(0.5, 2) * bad);
            else if (cmd.effects[s.id] > 0) deltas[s.id] = -Math.round(rand(0, 2) * bad);
        }
    } else {
        for (const [id, base] of Object.entries(cmd.effects)) {
            // 수치에 따른 반응 배율은 캐릭터 쪽 수치에만 (방 보안 같은 건 그대로)
            const react = id === g.board.escape?.guard ? 1 : odds.mult;
            let d = base * (mult[id] ?? 1) * react * rand(0.7, 1.3) * (crit ? 1.6 : 1);
            // 높을수록 잘 안 오름 (체감)
            if (id !== g.board.escape?.guard && !cmd.item) d *= (g.board.mode === 'confine' ? PACE : 0.5) * (id === 'resignation' ? 0.7 : id === 'affection' && d > 0 ? AFF_UP : 1); // 10일 동안 천천히 쌓이도록 전체 속도 (체념은 더 천천히). 아이템은 그대로
            if (d > 0 && !negIds.has(id)) d *= 1 - Math.max(0, g.values[id] ?? 0) / 160;
            else if (d > 0 && negIds.has(id) && id !== g.board.escape?.guard) d *= 1 - Math.max(0, g.values[id] ?? 0) / 150; // 공포 같은 것도 끝으로 갈수록 덜 오름
            deltas[id] = Math.round(d) || Math.sign(base);
        }
    }
    return { refused, crit, deltas, score: odds.score };
}

// 행동은 체력만 쓰고 시간은 흐르지 않는다. 날은 '하루 마치기'로만 넘어감.
function advanceTime(g, staminaCost) {
    g.stamina = clamp(g.stamina - staminaCost, 0, g.maxStamina);
    if (g.board.mode === 'confine') { const c = condOf(g); c.hunger = clamp(c.hunger + Math.round(rand(3, 5)), 0, 100); }
    return false;
}

// 밤사이 체력 회복: 기본 55 + 남은 빈 칸의 40~65% + 캐릭터 분위기(좋은 수치 - 나쁜 수치)에 따라 ±20%p
const NIGHT_BASE = 55;
function nightRecovery(g) {
    const guard = g.board.escape?.guard;
    const st = g.board.stats.filter((x) => x.id !== guard);
    const avg = (arr) => (arr.length ? arr.reduce((a, x) => a + normVal(g, x.id), 0) / arr.length : 50);
    const mood = avg(st.filter((x) => !x.negative)) - avg(st.filter((x) => x.negative));
    // 기본 55를 먼저 채우고, 그래도 빈 칸의 40~65%(+ 분위기 ±20, 20~80%)를 더 채운다
    const pct = clamp(Math.round(rand(40, 65) + mood / 5), 20, 80);
    const base = Math.min(NIGHT_BASE, g.maxStamina - g.stamina);
    const rest = g.maxStamina - g.stamina - base;
    return { pct, base, amount: base + Math.round((rest * pct) / 100) };
}

function timeLabel(g, day, slot) {
    return `Day ${day}`; // AI에 보내는 시간 표기 (하루 안의 시간대는 없앰)
}

// AI에 넘기는 최근 장면: 영어 판은 영어 원문, 행동 이름도 AI용(영어) 이름
// 장면마다 AI가 붙여 주는 한 줄 요약 (<<GIST: ...>>). 없으면 장면 마지막 두 문장으로 대신
function takeGist(raw) {
    let gist = '', outfit = null;
    const text = String(raw || '')
        .replace(/<<\s*GIST\s*[:=]?[ \t]*([^\n]*?)[ \t]*(?:>>|$)\n?/gim, (_, x) => { if (!gist) gist = x.trim(); return ''; }) // 닫는 >>를 빼먹어도 그 줄 끝까지
        .replace(/<<\s*OUTFIT\s*[:=]?[ \t]*([^\n]*?)[ \t]*(?:>>|$)\n?/gim, (_, x) => {
            const parts = x.split('|').map((v) => v.trim()).filter(Boolean);
            if (parts.length) {
                const kr = parts.find((v) => /[가-힣]/.test(v)) || '', en = parts.find((v) => !/[가-힣]/.test(v)) || parts[0];
                outfit = { en: en.slice(0, 160), ko: kr.slice(0, 80) };
            }
            return '';
        })
        .trim();
    return { text, gist: gist.slice(0, 300), outfit };
}
function setOutfit(g, o) { if (!o) return; const c = condOf(g); c.outfit = o.en; c.outfit_ko = o.ko || ''; }
function lastSentences(text, n = 2, max = 260) {
    const parts = String(text || '').replace(/\s+/g, ' ').trim().match(/[^.!?。…]+[.!?。…]+["”’」』)]*|[^.!?。…]+$/g) || [];
    const t = parts.slice(-n).join(' ').trim();
    return t.length > max ? '…' + t.slice(-max) : t;
}
function gistOf(e) { return e.gist || lastSentences(e.text, 2, 200); }

// AI에 넘기는 지난 일: 장면 글 전체 대신 행동·결과·한 줄 요약만 (토큰 절약 + 내용 꼬임 방지)
function recentLog(g, n = thrift() ? 6 : 10) {
    return g.log.filter((e) => e.text && !e.ending).slice(-n)
        .map((e) => `- ${timeLabel(g, e.day, e.slot)} · ${e.actionAi || e.action}${e.result ? ` (${RESULT_EN[e.result]})` : ''}: ${gistOf(e)}`).join('\n');
}
function lastSceneTail(g) {
    const e = g.log.filter((x) => x.text && !x.ending).slice(-1)[0];
    return e ? lastSentences(e.text, 2, 260) : '';
}
const GIST_RULE = 'After the scene, add one line in exactly this format: <<GIST: one English sentence summarizing what happened in this scene>>\nIf what the character is wearing changed in this scene or was not described yet, also add one line: <<OUTFIT: short English description | 같은 내용 짧은 한국어>>';

function narrTokens() {
    const o = store().options, l = o.narrLen;
    // 직접 정한 단어 수: 한국어는 단어당 토큰이 많아서 넉넉히
    const base = l === 'custom' ? Math.ceil(o.lenMax * 3.5) + 1500 : l === 'short' ? 2500 : l === 'long' ? 5000 : 3500;
    return clamp(base + (presetSource() ? 4000 : 0), 1500, 16000);
}

function lengthRule(ending = false) {
    const o = store().options, l = o.narrLen;
    if (ending) return l === 'custom' ? `between ${o.lenMax} and ${Math.round(o.lenMax * 1.8)} words` : l === 'long' ? '8-12 paragraphs' : '5-8 paragraphs';
    if (l === 'custom') return `between ${o.lenMin} and ${o.lenMax} words`;
    return l === 'short' ? '2-3 short paragraphs' : l === 'long' ? '6-9 paragraphs' : '4-6 paragraphs';
}

function lenControl() {
    const o = store().options;
    const opt = (v, t) => `<option value="${v}" ${o.narrLen === v ? 'selected' : ''}>${t}</option>`;
    return `<div class="tdc-row tdc-len"><label>글 길이</label>
    <select id="tdc-len">${opt('short', '짧게 (기본)')}${opt('normal', '보통')}${opt('long', '길게')}${opt('custom', '단어 수 직접')}</select>
    ${o.narrLen === 'custom' ? `<span class="tdc-len-num">최소 <input id="tdc-len-min" type="number" min="20" max="2000" step="10" value="${o.lenMin}"> ~ 최대 <input id="tdc-len-max" type="number" min="20" max="2000" step="10" value="${o.lenMax}"> 단어</span>` : ''}</div>`;
}

function narrationSystem(g, ch, ending = false) {
    const p = personaOf(g);
    const len = lengthRule(ending);
    const confine = g.board.mode === 'confine'
        ? `- The situation: ${ch.name} is being held in a locked room by ${p.name}. Keep the room, the locked door and the captivity consistent unless the story says otherwise. ${ch.name} reacts to being held the way their personality and current stats dictate.
`
        : '';
    return `You are the narrator of a text-based day-by-day challenge game. Play the character below and write the scene for the action that just happened.

[Character sheet]
${charSheet(g, ch, p)}

[Player — the user's character]
${personaText(p, ch)}

[Game]
${g.board.title} — ${g.board.premise}
Player's role: ${g.board.playerRole}

Rules:
- Write in ${outLang(g.lang)}, ${len} of novel-style prose. Always include ${ch.name}'s dialogue.
- Do not put a title, heading or label at the top (no [Title], 【…】, # or bold header). Start directly with the prose.
- Output only the scene prose (plus the tag lines asked for). No status panel, date/time/location line, stat list or info box — the game shows those itself, even if other instructions ask for one.
${confine}- ${ch.name}'s attitude, tone and distance must match the current stat levels (the states in parentheses). When stats are low, they do not open up easily.
- Keep ${ch.name}'s condition consistent from scene to scene: clothes, bound hands (if bound, never write ${ch.name} using their hands freely — re-read the condition before writing any hand movement), hygiene, hunger and energy (the energy is ${ch.name}'s own physical energy — when it is low they look and act tired).
- Never mention numbers or game terms like "affection points".
- The card's first message (greeting) has nothing to do with this game. Do not reuse its lines or scene.
- Do not write ${p.name}'s dialogue or inner thoughts at length. Their actions go only as far as given.
- If the result is "Refused", ${ch.name} rejects the action or resists it. "Great success" means it went better than expected.`;
}

function narrationPrompt(g, header, extra = '') {
    return `[Story so far]
${g.memory || '(nothing yet)'}

[Recent interactions — action (result): what happened]
${recentLog(g) || '(first scene)'}

[How the last scene ended]
${lastSceneTail(g) || '(first scene)'}

[Current state — after this action]
${statusBlock(g)}

[${charName(g)}'s condition — keep it consistent]
${condBlock(g)}

${header}${extra ? `\n${extra}` : ''}

Write the scene for this action in ${outLang(g.lang)}. Continue naturally from where the last scene ended; do not repeat earlier scenes.
${GIST_RULE}`;
}

// 화면 표시용 변화 줄 (한국어 이름)
function describeChanges(g, changes) {
    return changes.map((c) => {
        const s = g.board.stats.find((x) => x.id === c.id);
        const d = c.after - c.before;
        return `${s ? ko(s, 'name') : c.id} ${d > 0 ? '+' : ''}${d}`;
    }).join(', ');
}

async function summarizeDay(g, ch, day) {
    const entries = g.log.filter((e) => e.day === day && e.text);
    if (!entries.length) return;
    const en = g.lang === 'en';
    try {
        const logText = entries.map((e) => `- ${e.actionAi || e.action}${e.result ? ` (${RESULT_EN[e.result]})` : ''}: ${gistOf(e)}`).join('\n');
        const text = await ai('You are the record keeper. Summarize game logs briefly. Output only the summary.',
                `[Previous summary]\n${g.memory || '(none)'}\n\n[Day ${day} log]\n${logText}\n\nOutput the full summary in ${outLang(g.lang)}: the previous summary followed by 1-2 sentences on day ${day}, focused on how the relationship with ${ch.name} changed and the key interactions (what was accepted or refused). Keep the whole thing under ${thrift() ? (en ? '120 words' : '500 Korean characters') : (en ? '180 words' : '800 Korean characters')}, merging older days into fewer words. No titles, bracketed headers or "(none)" markers — only summary sentences.`, 600);
        const clean = text.split('\n').filter((l) => !/^\s*\[[^\]]*\]\s*$/.test(l) && !/^\s*\((없음|none)\)\s*$/i.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
        if (clean) { g.memory = clean.slice(0, thrift() ? 700 : 1000); persist(g); }
    } catch (e) { console.warn('[10일 챌린지] 요약 실패', e); }
}

// 직접 행동의 판정 태그: AI가 <<STATS {...}>> 형식을 조금 틀리게 닫아도(예: "}}") 읽고, 태그부터 끝까지 지운다
function parseStats(out) {
    const i = out.search(/<<\s*STATS/i);
    if (i < 0) return { text: out.trim(), deltas: {} };
    const json = extractJson(out.slice(i).replace(/^<<\s*STATS/i, ''));
    return { text: out.slice(0, i).trim(), deltas: json && typeof json === 'object' ? json : {} };
}

// 한글이 글자의 대부분인지 (번역이 다른 언어로 나오는 경우 걸러내기)
function looksKorean(t) {
    const hangul = (t.match(/[가-힣]/g) || []).length;
    const letters = (t.match(/[A-Za-z가-힣\u3040-\u30ff\u4e00-\u9fff]/g) || []).length;
    return letters > 0 && hangul / letters >= 0.5;
}

// ───────────────────────── 번역 (영어 판) ─────────────────────────
async function translateEntry(g, ch, entry) {
    if (g.lang !== 'en' || !entry.text) return;
    const o = store().options;
    const p = personaOf(g);
    entry.koError = null;
    translatingId = entry.id; render();
    try {
        const sys = sub(o.transPrompt || DEFAULT_TRANS_PROMPT, p.name, ch.name);
        const len = Math.max(narrTokens() * 2, 1500);
        let out = await ai(sys, `Translate the following into Korean.\n\n${entry.text}`, len, o.transProfile);
        if (out && !looksKorean(out)) {
            // 다른 언어(중국어 등)로 나오면 한 번 더 강하게 요청
            out = await ai(`${sys}\n\nThe translation MUST be in Korean (Hangul) only. Do not write Chinese, Japanese or English.`, `Translate the following English text into Korean (Hangul).\n\n${entry.text}`, len, o.transProfile);
        }
        if (!out) throw new Error('번역 결과가 비어 있어요');
        if (!looksKorean(out)) throw new Error('번역 결과가 한국어가 아니에요');
        entry.ko = out.replace(/^\s*(\[한국어로 번역할 글\]|Translate the following[^\n]*)\s*/i, '');
    } catch (err) {
        console.error('[10일 챌린지] 번역 실패', err);
        entry.ko = '';
        entry.koError = err.message || String(err);
    }
    translatingId = null;
}

// 자동 번역: 영어 판에서 켜 두면 글이 나오자마자 한글로 번역
async function autoTranslate(g, ch, entry) {
    if (g.lang !== 'en' || !store().options.autoTrans || !entry?.text || entry.error || entry.ko) return;
    busy = true; render();
    await translateEntry(g, ch, entry);
    busy = false; persist(g); render();
}

// ───────────────────────── UI ─────────────────────────
let busy = false;
let root = null;
let picking = false;
let menuOpen = false;
let shopOpen = false;
let editOpen = false;
let translatingId = null;
const showOrig = new Set(); // 원문 보기로 바꾼 장면 id
// 다시 그려도 입력 중인 글이 지워지지 않게 따로 보관
const drafts = { free: '', json: null, transPrompt: null, admin: '', cmdJson: null, shopJson: null };

function open() {
    const ch = currentChar();
    if (!ch) { toastr.info('실리에 캐릭터가 하나도 없어요.', '10일 챌린지'); return; }
    if (!root) {
        root = document.createElement('div');
        root.id = 'tdc-root';
        document.body.appendChild(root);
        root.addEventListener('click', onClick);
        root.addEventListener('input', onInput);
        root.addEventListener('change', onChange);
        root.addEventListener('keydown', (e) => {
            // 한글 조합 중 Enter는 무시 (마지막 글자 잘림·중복 전송 방지)
            if (e.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter' && !e.shiftKey && e.target.id === 'tdc-free') { e.preventDefault(); doFree(); }
            if (e.key === 'Enter' && e.target.id === 'tdc-admin-code') { e.preventDefault(); enterKey(); }
        });
    }
    // 열 때마다 서버에서 새로 읽기 (다른 기기에서 진행했을 수 있음).
    // 단, AI 호출(요약 포함)이 남아 있으면 그 결과가 들어갈 게임을 바꾸면 안 되므로 그대로 둔다.
    if (!busy && aiPending === 0) games.clear();
    // 열 때는 항상 첫 화면부터 (캐릭터마다 이어서 / 처음부터를 고르게)
    if (!busy) { picking = true; menuOpen = false; shopOpen = false; editOpen = false; }
    root.style.display = 'flex';
    render();
}
function close() { if (root) root.style.display = 'none'; }

// ───────── 명령 버튼 직접 고치기 (JSON) ─────────
// 게임 방식(감금/자유)마다 따로 저장. 새로 시작하는 판에 쓰이고, 원하면 진행 중인 판에도 적용.
const CMD_FIELDS_HELP = 'name: AI에 보내는 이름(영어 권장) · name_ko: 버튼 글자 · desc / desc_ko: 설명 · cost: 기본 체력 (감금 모드에선 실제로 2배, 다정한 명령 ×0.8 · force 명령 ×1.3, 거절당하면 ×1.2) · require: {"수치": 최소값} 잠금 조건 · effects: {"수치": 변화량} (감금 모드에선 2배로 적용) · react: {"수치": 가중치} 높을수록 잘 먹히면 +, 안 먹히면 - · force: true면 캐릭터가 거절 못 함 · cat: "talk"(상호작용) / "care"(돌보기) / "together"(함께하기) / "control"(통제) / "touch"(스킨십) — 관계가 나쁠 때 체력이 더 드는 건 talk·together·touch만, touch는 익숙함이 쌓이고, 호감 30 미만이면 오르는 호감 ×0.5 · 거절당하면 깎이는 호감 ×1.5, 호감 50~60이면 오르는 호감 ×1~1.5 · pain: 맞으면 쌓이는 고통 (0~100) · cond: 상태 변화 {"feed": true} 배부르게 / {"snack": true} 배고픔 −30 / {"clean": "self"|"full"} 씻기 / {"tidy": true} 청결 −20 / {"clothes": true} 옷 갈아입힘 / {"bound": true|false} 손 묶기·풀기 / {"full": true|false} 완전 결박 / {"gag": true|false} 재갈 · tool: 상점 도구 id (예: "rope") — 그 도구를 사야 버튼이 생기고 맨 아래 도구 칸에 나와요';

function customCmds(mode) {
    const c = store().options.customCmds;
    return c && Array.isArray(c[mode]) && c[mode].length ? c[mode] : null;
}

function defaultCmdsFor(ch, mode) {
    return defaultTemplate(ch, 'ko', mode).commands.map((c) => ({ ...c, cat: catOf(c) }));
}

function cmdEditor(ch, g) {
    const mode = modeFor(ch);
    const custom = customCmds(mode);
    const list = custom || defaultCmdsFor(ch, mode);
    const text = drafts.cmdJson ?? `[\n${list.map((c) => '  ' + JSON.stringify(c)).join(',\n')}\n]`;
    const stats = defaultTemplate(ch, 'ko', mode).stats.map((s) => `${s.id}(${s.name_ko || s.name})`).join(', ');
    const canApply = g && !g.ended && (g.board.mode === 'confine' ? 'confine' : 'free') === mode;
    return `<details class="tdc-group tdc-cmdedit" ${drafts.cmdJson !== null ? 'open' : ''}><summary>명령 버튼 고치기 (JSON) — ${mode === 'confine' ? '감금' : '자유'} 모드${custom ? ' · 직접 고친 목록 사용 중' : ''}</summary>
  <p class="tdc-dim">한 줄이 버튼 하나예요. 줄을 지우면 버튼이 빠지고, 복사해서 고치면 새 버튼이 생겨요 (최대 60개).<br>${esc(CMD_FIELDS_HELP)}<br>쓸 수 있는 수치: ${esc(stats)}</p>
  <textarea id="tdc-cmdjson" rows="10" spellcheck="false" ${busy ? 'disabled' : ''}>${esc(text)}</textarea>
  <div class="tdc-row"><button class="tdc-btn" data-a="cmdjson-save" ${busy ? 'disabled' : ''}>저장 (새 판부터)</button><button class="tdc-btn" data-a="cmdjson-reset" ${busy ? 'disabled' : ''}>기본값으로</button>${canApply ? `<button class="tdc-btn" data-a="cmdjson-apply" ${busy ? 'disabled' : ''}>진행 중인 판에도 적용</button>` : ''}</div>
</details>`;
}

function parseCmdJson(ch, mode) {
    const raw = drafts.cmdJson ?? JSON.stringify(customCmds(mode) || defaultCmdsFor(ch, mode));
    let arr;
    try { arr = JSON.parse(raw); } catch (err) { throw new Error(`JSON 형식이 틀렸어요: ${err.message}`); }
    if (!Array.isArray(arr)) throw new Error('맨 바깥은 [ ] 목록이어야 해요');
    // 판 정리 규칙으로 한 번 걸러서, 남는 버튼이 있는지 확인
    const tpl = defaultTemplate(ch, 'ko', mode);
    const checked = normalizeBoard({ ...tpl, commands: arr }, ch, 'ko', mode).commands;
    if (!checked.length) throw new Error('쓸 수 있는 버튼이 하나도 없어요. effects에 있는 수치 이름을 확인해 주세요');
    return { arr, kept: checked.length };
}

function saveCmdJson() {
    const ch = currentChar(); const o = store().options;
    try {
        const { arr, kept } = parseCmdJson(ch, modeFor(ch));
        if (!o.customCmds || typeof o.customCmds !== 'object') o.customCmds = {};
        o.customCmds[modeFor(ch)] = arr;
        drafts.cmdJson = null; save(); render();
        toastr.success(`명령 버튼 ${kept}개를 저장했어요${kept < arr.length ? ` (${arr.length - kept}개는 형식이 맞지 않아 빠져요)` : ''}. 새로 시작하는 판부터 적용돼요.`, '10일 챌린지');
    } catch (err) { toastr.error(err.message, '10일 챌린지'); }
}

function resetCmdJson() {
    const ch = currentChar();
    const o = store().options;
    if (!confirm('명령 버튼을 기본 목록으로 되돌릴까요?')) return;
    if (o.customCmds) delete o.customCmds[modeFor(ch)];
    drafts.cmdJson = null; save(); render();
}

function applyCmdJson(ch, g) {
    if (!g || g.ended) return;
    const mode = g.board.mode === 'confine' ? 'confine' : 'free';
    try {
        const { arr } = parseCmdJson(ch, mode);
        if (!confirm('진행 중인 판의 명령 버튼을 이 목록으로 바꿀까요? 수치와 기록은 그대로예요.')) return;
        g.board.commands = normalizeBoard({ ...g.board, commands: arr }, ch, g.lang, mode).commands;
        g.board.cmdVer = CMD_VER; g.board.costVer = COST_VER;
        persist(g); render();
        toastr.success('진행 중인 판에 적용했어요', '10일 챌린지');
    } catch (err) { toastr.error(err.message, '10일 챌린지'); }
}

function adminBox() {
    const m = store();
    if (!m.admin) return ''; // 관리자 모드는 숨김 ([😎] 칸으로만 켬)
    const v = Number.isFinite(m.adminAff) ? m.adminAff : '';
    return `<div class="tdc-group tdc-admin"><b>관리자 모드 켜짐 (테스트용)</b>
    <span class="tdc-dim">소지금 ${won(ADMIN_MONEY)}으로 시작해요. 끄면 켜기 전 소지금·물건으로 돌아가요.</span>
    <label>처음 시작할 때 호감도 (-100~100, 비우면 원래대로 -10~10 랜덤)</label>
    <div class="tdc-row"><input id="tdc-admin-aff" type="number" min="-100" max="100" step="1" value="${v}" placeholder="랜덤" ${busy ? 'disabled' : ''}><button class="tdc-btn" data-a="admin-off" ${busy ? 'disabled' : ''}>관리자 모드 끄기</button></div></div>`;
}

// [😎] 칸: 맞는 코드면 폭력·스킨십 버튼이 열리고(한 번 넣으면 저장), 관리자 코드면 관리자 모드
function keyBox() {
    const m = store();
    if (m.spicy && !m.spicyKey) m.spicyKey = true; // 예전 저장값
    const tail = m.spicyKey
        ? `<label class="tdc-check" title="폭력·스킨십 버튼 켜기/끄기"><input type="checkbox" data-a="spicy-toggle" ${m.spicy ? 'checked' : ''} ${busy ? 'disabled' : ''}></label>`
        : `<button class="tdc-btn" data-a="key" ${busy ? 'disabled' : ''}>확인</button>`;
    const off = m.spicyKey && !drafts.keyOpen; // 열린 뒤엔 회색으로 잠금 (😎를 누르면 다시 입력 가능)
    return `<div class="tdc-row tdc-key"><span data-a="key-open">😎</span><input id="tdc-admin-code" type="password" placeholder="소문자띄어쓰기없음" value="${off ? '' : esc(drafts.admin)}" ${busy || off ? 'disabled' : ''}>${tail}</div>`;
}
async function enterKey() {
    const m = store();
    let h = '';
    try { h = await sha256(drafts.admin.trim()); } catch (err) { console.warn('[10일 챌린지] 코드 확인 실패', err); }
    if (h === SPICY_HASH) { m.spicy = true; m.spicyKey = true; drafts.admin = ''; drafts.keyOpen = false; save(); toastr.success('열렸어요', '10일 챌린지'); render(); return; }
    if (h === ADMIN_HASH && !m.admin) { drafts.keyOpen = false; adminOn(); return; }
    toastr.error('코드가 틀렸어요', '10일 챌린지');
}
function adminOn() {
    const m = store();
    m.adminPrev = { money: m.money, points: m.points, inv: { ...m.inv } };
    m.admin = true; m.money = ADMIN_MONEY; drafts.admin = '';
    save(); toastr.success('관리자 모드를 켰어요', '10일 챌린지'); render();
}

function adminOff() {
    const m = store();
    const p = m.adminPrev || {};
    m.money = Number.isFinite(p.money) ? p.money : START_MONEY;
    m.points = Number.isFinite(p.points) ? p.points : m.points;
    m.inv = p.inv && typeof p.inv === 'object' ? p.inv : {};
    delete m.admin; delete m.adminPrev; delete m.adminAff;
    save(); toastr.info('관리자 모드를 껐어요. 소지금·물건을 켜기 전으로 돌렸어요.', '10일 챌린지'); render();
}

function onInput(e) {
    const id = e.target.id;
    if (id === 'tdc-free') drafts.free = e.target.value;
    if (id === 'tdc-json') drafts.json = e.target.value;
    if (id === 'tdc-trans-prompt') drafts.transPrompt = e.target.value;
    if (id === 'tdc-admin-code') drafts.admin = e.target.value;
    if (id === 'tdc-cmdjson') drafts.cmdJson = e.target.value;
    if (id === 'tdc-shopjson') drafts.shopJson = e.target.value;
}

function onChange(e) {
    const id = e.target?.id;
    const o = store().options;
    const ch = currentChar();
    const g = ch && getGame(ch.avatar);
    if (id === 'tdc-len') { o.narrLen = e.target.value; save(); render(); }
    if (id === 'tdc-len-min' || id === 'tdc-len-max') {
        const v = clamp(Math.round(+e.target.value || 0), 20, 2000);
        if (id === 'tdc-len-min') { o.lenMin = v; if (o.lenMax < v) o.lenMax = v; } else { o.lenMax = v; if (o.lenMin > v) o.lenMin = v; }
        save(); render();
    }
    if (id === 'tdc-admin-aff') {
        const m = store(), raw = e.target.value.trim();
        if (raw === '' || !Number.isFinite(+raw)) delete m.adminAff; else m.adminAff = clamp(Math.round(+raw), -100, 100);
        e.target.value = Number.isFinite(m.adminAff) ? m.adminAff : '';
        save();
    }
    if (id === 'tdc-profile') { o.profile = e.target.value; save(); }
    if (id === 'tdc-trans-profile') { o.transProfile = e.target.value; save(); }
    if (id === 'tdc-warmth') { const g = getGame(currentChar()?.avatar); if (g && WARMTHS[e.target.value]) { g.board.warmth = e.target.value; persist(g); render(); } }
    if (id === 'tdc-temper') { const g = getGame(currentChar()?.avatar); if (g && TEMPERS[e.target.value]) { g.board.temper = e.target.value; persist(g); render(); } }
    if (id === 'tdc-autotrans') { o.autoTrans = e.target.checked; save(); render(); }
    if (id === 'tdc-ctx') { o.ctx = e.target.value === 'full' ? 'full' : 'save'; save(); }
    if (id === 'tdc-preset') { o.presetSrc = e.target.value; delete o.usePreset; save(); render(); }
    if (id === 'tdc-relation') { o.noRelation = !e.target.checked; save(); render(); }
    if (id === 'tdc-mode') { o.mode = e.target.value === 'free' ? 'free' : 'confine'; drafts.cmdJson = null; save(); render(); }
    if (id === 'tdc-lang') { o.lang = e.target.value === 'en' ? 'en' : 'ko'; save(); render(); }
    if (id === 'tdc-persona') {
        o.persona = e.target.value; save();
        // 진행 중인 판에서 바꾸면 그 판의 페르소나도 바뀜
        if (g && !picking) { g.persona = e.target.value; persist(g); }
        render();
    }
    if (id === 'tdc-char') {
        selectChar(e.target.value);
        picking = true;
        menuOpen = false; editOpen = false; drafts.json = null; drafts.free = '';
        render();
    }
}

function render() {
    if (!root || root.style.display === 'none') return;
    const ch = currentChar();
    if (!ch) { close(); return; }
    const state = games.get(ch.avatar);
    let inner;
    if (state === undefined) {
        ensureLoaded(ch.avatar);
        inner = `${headSimple(ch)}<div class="tdc-setup"><p class="tdc-dim">불러오는 중…</p></div>`;
    } else if (state === 'error') {
        inner = `${headSimple(ch)}<div class="tdc-setup"><p class="tdc-err">진행 파일을 불러오지 못했어요. 실리 서버 연결을 확인해 주세요.</p><div class="tdc-row"><button class="tdc-btn tdc-primary" data-a="retry">다시 시도</button></div></div>`;
    } else {
        inner = state && !picking && (state.board.mode !== 'confine' || isAdult(ch)) ? renderGame(state, ch) : renderSetup(ch, state);
    }
    const logEl0 = root.querySelector('.tdc-log');
    const stick = !logEl0 || logEl0.scrollHeight - logEl0.scrollTop - logEl0.clientHeight < 40;
    const logScroll = logEl0?.scrollTop ?? 0;
    const bodyScroll = root.querySelector('.tdc-body')?.scrollTop ?? 0;
    const menuScroll = root.querySelector('.tdc-menu')?.scrollTop ?? 0;
    const setupScroll = root.querySelector('.tdc-setup')?.scrollTop ?? 0;
    const cmdsScroll = root.querySelector('.tdc-cmds')?.scrollTop ?? 0;
    root.innerHTML = `<div class="tdc-win">${inner}${shopOpen ? renderShop() : ''}</div>`;
    const logEl = root.querySelector('.tdc-log');
    if (logEl) logEl.scrollTop = stick ? logEl.scrollHeight : logScroll;
    const bodyEl = root.querySelector('.tdc-body');
    if (bodyEl) bodyEl.scrollTop = bodyScroll;
    const menuEl = root.querySelector('.tdc-menu');
    if (menuEl) menuEl.scrollTop = menuScroll;
    const setupEl = root.querySelector('.tdc-setup');
    if (setupEl) setupEl.scrollTop = setupScroll;
    const cmdsEl = root.querySelector('.tdc-cmds');
    if (cmdsEl) cmdsEl.scrollTop = cmdsScroll;
}

// 캐릭터마다: "19세 이상" 체크를 해야 감금 10일 모드가 보임 (안 하면 자유 육성만)
function isAdult(ch) { return !!store().adult?.[ch?.avatar]; }
function modeFor(ch) { return isAdult(ch) ? store().options.mode : 'free'; }
function avatarUrl(ch) { return `/thumbnail?type=avatar&file=${encodeURIComponent(ch.avatar)}`; }
function headSimple(ch) {
    return `<div class="tdc-head"><img class="tdc-ava" src="${avatarUrl(ch)}" alt=""><div class="tdc-title">10일 챌린지<small>${esc(ch.name)} · 소지금 ${won(store().money)}</small></div><button class="tdc-x tdc-txt" data-a="shop">상점</button><button class="tdc-x" data-a="close">✕</button></div>`;
}

function presetNamesOf(g, ch) { return { user: personaOf(g).name, char: ch.name }; }

// 프리셋 글을 어디서 가져올지: '' = 안 보냄, '@conn' = 연결 프로필에 묶인 프리셋, 그 밖 = 실리에 저장된 프리셋 이름
function presetSource() {
    const o = store().options;
    if (typeof o.presetSrc === 'string') return o.presetSrc;
    return o.usePreset ? '@conn' : ''; // 예전 설정(켜기/끄기) 이어받기
}

function savedPresetNames() {
    try {
        const { preset_names } = ctx().getPresetManager?.('openai')?.getPresetList() || {};
        const names = Array.isArray(preset_names) ? preset_names : Object.keys(preset_names || {});
        return names.filter(Boolean).sort((a, b) => String(a).localeCompare(String(b), 'ko'));
    } catch { return []; }
}

function presetSelect() {
    const cur = presetSource();
    const names = savedPresetNames();
    const missing = cur && cur !== '@conn' && !names.includes(cur);
    return `<select id="tdc-preset" ${busy ? 'disabled' : ''}>
  <option value="" ${cur ? '' : 'selected'}>안 보냄 (기본) — 확장 지시문만</option>
  <option value="@conn" ${cur === '@conn' ? 'selected' : ''}>연결 프로필에 묶인 프리셋</option>
  ${names.map((n) => `<option value="${esc(n)}" ${n === cur ? 'selected' : ''}>저장된 프리셋: ${esc(n)}</option>`).join('')}
  ${missing ? `<option value="${esc(cur)}" selected>(없어진 프리셋: ${esc(cur)})</option>` : ''}
</select>
<p class="tdc-dim">장면·엔딩 글에만 붙여요. 프리셋 안의 켜진 프롬프트 글만 가져오고, 온도 같은 생성 설정은 연결 쪽을 따라요.<br><b>추천:</b> 문체·수위 규칙만 남긴 가벼운 확장용 프리셋.<br><b>비추천:</b> 매크로·변수·상태창(HUD)·생각 과정이 들어간 무거운 프리셋 — 채팅 기록이나 카드를 끌어오는 매크로는 확장에서 비워서 보내기 때문에 내용이 빠지거나, 형식이 꼬이거나, 빈 답이 올 수 있어요.</p>`;
}

function ctxSelect() {
    const o = store().options;
    return `<select id="tdc-ctx" ${busy ? 'disabled' : ''}>
  <option value="save" ${o.ctx !== 'full' ? 'selected' : ''}>절약 (기본) — 캐릭터 정리본 + 최근 장면 2개</option>
  <option value="full" ${o.ctx === 'full' ? 'selected' : ''}>자세히 — 카드 전체 + 최근 장면 4개 (토큰 많이 씀)</option>
</select>`;
}

// ── 즐겨찾기 (확장 안에서만 쓰는 목록: 캐릭터 아바타 / 페르소나 id) ──
function favList(kind) {
    const m = store();
    if (!m.fav || typeof m.fav !== 'object') m.fav = {};
    if (!Array.isArray(m.fav[kind])) m.fav[kind] = [];
    return m.fav[kind];
}
function isFav(kind, id) { return favList(kind).includes(id); }
function toggleFav(kind, id) {
    if (!id) return;
    const list = favList(kind);
    const i = list.indexOf(id);
    if (i >= 0) list.splice(i, 1); else list.push(id);
    save();
}
function favBtn(kind, id) {
    const on = isFav(kind, id);
    return `<button class="tdc-fav ${on ? 'on' : ''}" data-a="fav" data-kind="${kind}" data-k="${esc(id || '')}" title="${on ? '즐겨찾기 해제' : '즐겨찾기'}" ${busy || !id ? 'disabled' : ''}>${on ? '★' : '☆'}</button>`;
}
// 즐겨찾기를 맨 위 묶음으로
function favGroups(items, kind, idOf, optHtml) {
    const fav = items.filter((x) => isFav(kind, idOf(x)));
    const rest = items.filter((x) => !isFav(kind, idOf(x)));
    if (!fav.length) return rest.map(optHtml).join('');
    return `<optgroup label="즐겨찾기">${fav.map(optHtml).join('')}</optgroup><optgroup label="전체">${rest.map(optHtml).join('')}</optgroup>`;
}

function personaSelect(cur) {
    const list = personas();
    if (!list.length) return '<p class="tdc-dim">실리에 페르소나가 없어요. 실리 기본 이름으로 진행해요.</p>';
    const missing = cur && !list.some((p) => p.id === cur);
    const opt = (p) => `<option value="${esc(p.id)}" ${p.id === cur ? 'selected' : ''}>${isFav('persona', p.id) ? '★ ' : ''}${esc(p.name)}</option>`;
    return `<div class="tdc-pick"><select id="tdc-persona" ${busy ? 'disabled' : ''}>
  ${favGroups(list, 'persona', (p) => p.id, opt)}
  ${missing ? `<option value="${esc(cur)}" selected>(없어진 페르소나)</option>` : ''}
</select>${favBtn('persona', missing ? '' : cur)}</div>`;
}

// 번역 설정 (영어 판에서만)
function transSettings() {
    const o = store().options;
    const text = drafts.transPrompt ?? o.transPrompt;
    return `<div class="tdc-group">
  <label class="tdc-check"><input type="checkbox" id="tdc-autotrans" ${o.autoTrans ? 'checked' : ''}> 자동 번역 (영어 판에서 글이 나오면 바로 한글로)</label>
  <label>한글 번역용 연결</label>
  ${profileSelect('tdc-trans-profile', o.transProfile, '실리 메인 API')}
  <label>번역 프롬프트 <span class="tdc-dim">({{char}}, {{user}} 사용 가능)</span></label>
  <textarea id="tdc-trans-prompt" rows="6">${esc(text)}</textarea>
  <div class="tdc-row"><button class="tdc-btn" data-a="trans-save" ${busy ? 'disabled' : ''}>번역 프롬프트 저장</button><button class="tdc-btn" data-a="trans-default" ${busy ? 'disabled' : ''}>기본값으로</button></div>
</div>`;
}

function renderSetup(ch, g) {
    const o = store().options;
    const personaCur = personaOf(null).id;
    return `${headSimple(ch)}
<div class="tdc-setup">
  <p><b>${esc(ch.name)}</b>와(과) 함께하는 챌린지. 날짜와 시간이 흐르고, 숫자는 확장이 계산하고, 장면 글은 고른 AI가 써요.</p>
  <label>캐릭터 시트</label>
  ${charPicker(ch)}
  <label class="tdc-check"><input type="checkbox" id="tdc-relation" ${o.noRelation ? '' : 'checked'} ${busy ? 'disabled' : ''}> 유저와의 관계도 가져오기</label>
  <p class="tdc-dim">${o.noRelation ? '카드에 적힌 유저와의 관계·추억을 뺀 확장용 캐릭터 정리본을 만들어 이 판에 저장해요. 처음 보는 사이로 시작해요.' : '카드에 적힌 유저와의 관계를 그대로 가져와요.'}</p>
  ${g && !g.ended ? `<div class="tdc-group"><b>진행 중: ${g.day}일째${g.board.dayLimit ? ` / ${g.board.dayLimit}일` : ''}</b><span class="tdc-dim">${esc(ko(g.board, 'title'))}</span>
    <div class="tdc-row"><button class="tdc-btn tdc-primary" data-a="back" ${busy ? 'disabled' : ''}>이어하기</button><button class="tdc-btn danger" data-a="reset" ${busy ? 'disabled' : ''}>처음부터</button></div>
    <p class="tdc-dim">이어하기는 바로 이어서 해요. 처음부터는 확장에 쌓인 이 캐릭터의 내용(장면·수치)을 초기화해요. 새 판은 아래 설정을 고르고 처음부터 시작을 누르면 시작돼요.</p></div>` : ''}
  ${g && g.ended ? `<div class="tdc-group"><b>지난 판: ${g.reward ? ENDING_KO[g.reward.grade] : '끝남'}</b><span class="tdc-dim">엔딩을 봤어요. 이 캐릭터는 처음부터 다시 시작해야 해요.</span></div>` : ''}
  <label class="tdc-check"><input type="checkbox" data-a="adult" ${isAdult(ch) ? 'checked' : ''} ${busy ? 'disabled' : ''}> 이 캐릭터는 19세 이상입니다</label>
  <label>게임 방식</label>
  <select id="tdc-mode" ${busy ? 'disabled' : ''}>
    <option value="free" ${modeFor(ch) === 'free' ? 'selected' : ''}>자유 육성 — 관계 쌓기 (30일)</option>
    ${isAdult(ch) ? `<option value="confine" ${modeFor(ch) === 'confine' ? 'selected' : ''}>10일 챌린지 — 감금 10일, 어떻게든 방에 붙잡아 두기</option>` : ''}
  </select>
  ${modeFor(ch) === 'confine' ? `<p class="tdc-dim">캐릭터가 잠긴 방에서 깨어나요. 10일 동안 붙잡아 두면 끝까지 가요. ${ESCAPE_FROM_DAY}일째부터는 탈출 의지가 방 보안보다 높으면 틈을 봐서 탈출을 시도해요. 처음 빠져나가면 겨우 붙잡지만, 두 번째로 빠져나가면 배드 엔딩이에요. 방 보안은 매일 떨어져요.</p>` : ''}
  <label>내 페르소나</label>
  ${personaSelect(personaCur)}
  <label>쓸 AI 연결</label>
  ${profileSelect('tdc-profile', o.profile, '실리 메인 API (지금 연결된 것)')}
  <label>진행 언어</label>
  <select id="tdc-lang" ${busy ? 'disabled' : ''}>
    <option value="ko" ${o.lang === 'ko' ? 'selected' : ''}>한국어로 바로 쓰기</option>
    <option value="en" ${o.lang === 'en' ? 'selected' : ''}>영어로 쓰기 (번역 버튼으로 한글 보기)</option>
  </select>
  ${o.lang === 'en' ? `<p class="tdc-dim">장면 글이 영어로 나와요. 버튼·수치 이름은 한국어로 보여요. 장면 아래 번역을 누르면 아래 번역용 연결로 그 장면만 번역해요.</p>${transSettings()}` : ''}
  ${lenControl()}
  <label>AI에 보내는 양</label>
  ${ctxSelect()}
  <label>프리셋 프롬프트 글</label>
  ${presetSelect()}
  ${keyBox()}
  ${g && !g.ended ? '' : `<div class="tdc-row">
    <button class="tdc-btn tdc-primary" data-a="${g ? 'restart' : 'basic'}" ${busy ? 'disabled' : ''}>${busy ? '준비 중…' : '처음부터 시작'}</button>
  </div>`}
  <p class="tdc-dim">판은 캐릭터마다 따로 저장돼요. 실리 채팅은 건드리지 않아요.</p>
  <div class="tdc-row tdc-danger-zone"><button class="tdc-btn danger" data-a="resetall" ${busy ? 'disabled' : ''}>전체 초기화</button><span class="tdc-dim">모든 캐릭터의 진행, 소지금·포인트·물건을 지워요 (소지금은 ${won(START_MONEY)}으로)</span></div>
  ${adminBox()}
  ${cmdEditor(ch, g)}
</div>`;
}

function charPicker(ch) {
    const idx = store().index;
    const items = ctx().characters.filter(Boolean)
        .map((x) => ({ x, st: idx[x.avatar] === 1 ? 2 : idx[x.avatar] ? 1 : 0 }))
        .sort((a, b) => (b.st - a.st) || String(a.x.name).localeCompare(String(b.x.name), 'ko'));
    const opt = ({ x, st }) => `<option value="${esc(x.avatar)}" ${x.avatar === ch.avatar ? 'selected' : ''}>${isFav('char', x.avatar) ? '★ ' : ''}${esc(x.name)}${st === 2 ? ' (진행 중)' : st === 1 ? ' (엔딩 봄)' : ''}</option>`;
    return `<div class="tdc-pick"><select id="tdc-char" ${busy ? 'disabled' : ''}>${favGroups(items, 'char', (it) => it.x.avatar, opt)}</select>${favBtn('char', ch.avatar)}</div>`;
}

function freeOddsTxt(g) {
    const o = commandOdds(g, { react: {}, require: {}, force: false });
    return `${reactKo(o.score)}${clueOn() ? ` · 거절 ${pctTxt(o.refuse)} · 대성공 ${pctTxt(o.crit)}` : ''}`;
}
function pctTxt(x) { return `${Math.round(x * 100)}%`;
}
// 예전 판 기록에 남은 이모지 머리표(👋 🚪 ✏️ 🏁 ★ 🎁 🧪 😴 등)는 보여줄 때 떼어냄
function plainLabel(t) { return String(t ?? '').replace(/^\u270F\uFE0F?\s*/u, '직접: ').replace(/^(?:[\p{Extended_Pictographic}\u2605\uFE0F\u200D]+\s*)+/u, ''); }
function reactKo(score) { return score <= -30 ? '매우 싫어함' : score <= -10 ? '싫어함' : score < 10 ? '보통' : score < 30 ? '좋아함' : '매우 좋아함'; }
function statKoName(b, id) { const s = b.stats.find((x) => x.id === id); return s ? ko(s, 'name') : id; }

function bar(s, v) {
    const w = clamp(pct(s, v), 0, 100);
    return `<div class="tdc-stat ${s.negative ? 'neg' : ''}" title="${esc(ko(s, 'desc'))}">
  <div class="tdc-stat-top"><span>${esc(ko(s, 'name'))}</span><span class="tdc-lv">${esc(statLevelKo(s, v))}</span><span class="tdc-num">${v}</span></div>
  <div class="tdc-bar ${smin(s) < 0 ? 'mid' : ''}"><i style="width:${w}%"></i></div></div>`;
}

function entryBody(g, e) {
    if (!e.text) return '';
    if (g.lang !== 'en') return scene(e.text);
    const orig = showOrig.has(e.id);
    let body;
    if (translatingId === e.id) body = `${scene(e.text, 'tdc-orig')}<div class="tdc-dim">번역 중…</div>`;
    else if (e.ko && !orig) body = scene(e.ko);
    else body = scene(e.text, 'tdc-orig');
    const tools = [];
    if (e.ko) tools.push(`<button class="tdc-mini" data-a="orig" data-k="${esc(e.id)}">${orig ? '한글 보기' : '원문 보기'}</button>`);
    if (e.koError) body += `<div class="tdc-err">번역 실패: ${esc(e.koError)}</div>`;
    if (translatingId !== e.id && !busy) tools.push(`<button class="tdc-mini" data-a="retrans" data-k="${esc(e.id)}">${e.ko || e.koError ? '다시 번역' : '번역'}</button>`);
    return body + (tools.length ? `<div class="tdc-row tdc-tools">${tools.join('')}</div>` : '');
}

// 예전 감금 판에 새로 생긴 명령 버튼을 붙여 줌 (한 번만)
function upgradeBoard(g, ch) {
    const b = g.board;
    if ((g.tailClean || 0) < 2) { // 예전 장면에 붙은 상태창·떼지 못한 태그 정리 (한 번만)
        for (const e of g.log) if (e.text) {
            const t = takeGist(e.text);
            e.text = e.ending ? t.text : stripStatusTail(t.text);
            if (t.gist && !e.gist) e.gist = t.gist;
            if (t.outfit) setOutfit(g, t.outfit);
            if (e.ko) e.ko = takeGist(e.ko).text;
        }
        g.tailClean = 2; persist(g);
    }
    // 예전 판: 명령 비용 2배로 (한 번만)
    // 체력 2배를 했던 판(costVer 2)은 원래 값으로 되돌림
    if ((b.costVer || 1) < COST_VER) {
        if (b.costVer === 2) for (const c of b.commands) c.cost = Math.max(0, Math.round(c.cost / 2));
        b.costVer = COST_VER; persist(g);
    }
    if ((b.cmdVer || 1) >= CMD_VER) return;
    const mode = b.mode === 'confine' ? 'confine' : 'free';
    const fresh = normalizeBoard(defaultTemplate(ch, g.lang, mode), ch, g.lang, mode).commands;
    for (const c of b.commands) if (c.name === 'Keep watch all night') { const f = fresh.find((x) => x.name === 'Stand guard at the door'); if (f) Object.assign(c, { name: f.name, name_ko: f.name_ko, desc: f.desc, desc_ko: f.desc_ko }); }
    if (mode === 'free') b.commands = b.commands.filter((c) => c.name !== 'Physical touch'); // 손잡기·포옹·키스로 나뉨
    b.commands = b.commands.filter((c) => !['Slam the wall', 'Grab by the collar', 'Search the room', 'Give a gift'].includes(c.name) && !/^(give (a |them a )?gift|선물 ?주기)$/i.test(c.name_ko || '') && !/^give (a |them a )?gift$/i.test(c.name)); // 위협하기 하나로 합침 · 선물은 산 선물 버튼으로
    for (const c of b.commands) if (c.name === 'Intimidate' && c.name_ko === '겁주기') c.name_ko = '위협하기';
    for (const c of b.commands) { const f = fresh.find((x) => x.name === c.name); if (f) { c.cat = f.cat; if (f.cond && !c.cond) c.cond = f.cond; } }
    for (const f of fresh) if (!b.commands.some((c) => c.name === f.name)) b.commands.push(f);
    b.cmdVer = CMD_VER;
    persist(g);
}

// 묶기/풀기 같은 짝 버튼은 지금 상태에 맞는 쪽만 보여줌
const TOGGLE_CMDS = {
    'Tie their hands': (c) => !c.bound, 'Untie their hands': (c) => c.bound,
    'Tie them up completely': (c) => !c.full, 'Untie their legs': (c) => c.full,
    'Gag them': (c) => !c.gag, 'Remove the gag': (c) => c.gag,
};
function cmdShown(g, c) {
    if (missingTool(g, c)) return false; // 도구가 없으면 버튼 자체가 없음
    if (spicyLocked(c)) return false;
    const f = TOGGLE_CMDS[c.name];
    return !f || g.board.mode !== 'confine' || !!f(condOf(g));
}

function renderGame(g, ch) {
    upgradeBoard(g, ch);
    const b = g.board;
    const talents = allTalents(g);
    const cmdItems = allCmds(g).map((c, i) => {
        if (!cmdShown(g, c)) return null;
        const locked = Object.entries(c.require || {}).filter(([id, min]) => (g.values[id] ?? 0) < min);
        const lockTxt = locked.map(([id, min]) => `${statKoName(b, id)} ${min}`).join(', ');
        const cost = costOf(g, c);
        const noSta = g.stamina < cost;
        const tool = missingTool(g, c);
        const odds = commandOdds(g, c);
        const eye = clueOn();
        const cv = isViolent(c) && b.mode === 'confine' && b.temper ? (() => { const fx = { ...c.effects }; temperShift(g, fx); return { ...c, effects: fx }; })() : c; // 성향 반영해서 보여줌
        const eff = eye ? expectRange(g, cv, odds) : Object.entries(cv.effects).map(([id, d]) => `${statKoName(b, id)}${d > 0 ? '↑' : '↓'}`).join(' ');
        const oddsTxt = `${c.force ? '강제 · ' : ''}반응 ${reactKo(odds.score)}${eye ? ` · 거절 ${pctTxt(odds.refuse)} · 대성공 ${pctTxt(odds.crit)}` : ''}`;
        const tip = [ko(c, 'desc'), eff, cost ? `체력 ${cost}${cost > c.cost ? ` (기본 ${c.cost} + 관계 ${cost - c.cost})` : ''}` : '', oddsTxt, locked.length ? `필요: ${lockTxt}` : '', tool ? `${tool.name_ko}이(가) 있어야 해요 (상점)` : ''].filter(Boolean).join('\n');
        const rc = '';
        return { cat: b.mode === 'confine' && inToolRow(c) ? 'tool' : catOf(c), html: `<button class="tdc-cmd ${locked.length || tool ? 'locked' : ''} ${rc}" data-a="cmd" data-i="${i}" ${busy || noSta || tool || g.ended ? 'disabled' : ''} title="${esc(tip)}">
  <span class="tdc-cmd-name"><span class="tdc-cmd-label">${esc(ko(c, 'name'))}</span><small class="tdc-cost">${cost}</small></span>
  ${eye ? `<span class="tdc-cmd-eye">${odds.refuse >= 0.005 ? `거절 ${pctTxt(odds.refuse)} · ` : ''}${esc(eff)}</span>` : ''}
  <span class="tdc-cmd-sub">${esc(eff)}<br>${esc(oddsTxt)}${locked.length ? `<br>필요: ${esc(lockTxt)}` : ''}${tool ? `<br>필요: ${esc(tool.name_ko)} (상점)` : ''}</span></button>` };
    });
    // 종류별로 묶어서: 상호작용 → 통제 → 스킨십
    const cmds = CATS.map(([k, label]) => {
        const list = cmdItems.filter((x) => x && x.cat === k);
        return list.length ? `<div class="tdc-cat">${label}</div>${list.map((x) => x.html).join('')}` : '';
    }).join('');
    const toolList = cmdItems.filter((x) => x && x.cat === 'tool');
    const invItems = shopList().filter((it) => (it.kind === 'gift' || it.kind === 'potion') && owns(it.id)); // 산 선물·약은 맨 아래
    const toolCmds = toolList.length ? `<div class="tdc-cat">도구</div>${toolList.map((x) => x.html).join('')}` : '';
    const log = g.log.slice(-30).map((e, idx, arr) => {
        const last = idx === arr.length - 1;
        const tag = e.kind === 'event' ? 'event' : e.kind === 'day' ? 'day' : '';
        const res = RESULT_TXT[e.result] ? ` <span class="tdc-res ${e.result}">${RESULT_TXT[e.result]}</span>` : '';
        return `<div class="tdc-entry ${tag}">
  <div class="tdc-entry-h">${e.kind === 'day' ? '' : `<span>${e.day}일째</span> `}<b>${esc(plainLabel(e.action))}</b>${res}</div>
  ${e.changes ? `<div class="tdc-delta">${esc(e.changes)}</div>` : ''}
  ${entryBody(g, e)}
  ${e.error ? `<div class="tdc-err">글 쓰기 실패: ${esc(e.error)}</div>` : ''}
  ${last && e.ending === 'pending' && !g.reward && !busy ? '<button class="tdc-mini" data-a="reending">엔딩 다시 쓰기</button>' : ''}
  ${last && (e.text || e.error) && e.kind === 'act' && !e.free && !e.ending && !g.ended && !busy ? '<button class="tdc-mini" data-a="reroll">다시 쓰기</button>' : ''}
</div>`;
    }).join('') || `<div class="tdc-entry">${scene(ko(b, 'premise'))}</div>`;
    const sta = Math.round((g.stamina / g.maxStamina) * 100);
    const p = personaOf(g);
    const o = store().options;
    return `
<div class="tdc-head"><img class="tdc-ava" src="${avatarUrl(ch)}" alt=""><div class="tdc-title">${esc(ko(b, 'title'))}<small>${g.day}일째${b.dayLimit ? ` / ${b.dayLimit}일` : ''}${g.ended ? ' · 끝' : ''} · 나: ${esc(p.name)}${g.lang === 'en' ? ' · 영어' : ''}</small></div>
<button class="tdc-x tdc-txt" data-a="shop">상점</button><button class="tdc-x" data-a="menu">☰</button><button class="tdc-x" data-a="close">✕</button></div>
<div class="tdc-body">
  <div class="tdc-side">
    <div class="tdc-sta" title="${esc(ch.name)}의 체력 — 행동할 때마다 줄고, 하루를 마치면 일부 회복돼요"><span>${esc(ch.name)} 체력</span><div class="tdc-bar sta"><i style="width:${sta}%"></i></div><span class="tdc-num">${g.stamina}</span><button class="tdc-mini tdc-rest" data-a="rest" ${busy || g.ended ? 'disabled' : ''} title="다음 날로 넘어가요. 밤사이 체력이 기본 ${NIGHT_BASE} + 남은 칸의 40~65% 회복돼요 (캐릭터 분위기가 좋을수록 더)">하루 마치기</button></div>
    ${b.escape && !g.ended ? (() => { const c = escapeChance(g), n = escapeChance(g, true); return `<div class="tdc-risk r${riskLabel(n) === '높음' ? 3 : riskLabel(n) === '보통' ? 2 : riskLabel(n) === '낮음' ? 1 : 0}" title="${ESCAPE_FROM_DAY}일째부터 탈출 의지가 방 보안보다 높으면 탈출을 시도해요. 밤(하루 마치기)에 가장 위험해요. 처음 빠져나가면 겨우 붙잡고, 두 번째로 빠져나가면 배드 엔딩.">탈출 위험: ${g.day < ESCAPE_FROM_DAY ? (escapeSigns(g) ? `내일부터 · <b>탈출을 준비하는 기색</b>` : `없음 (${ESCAPE_FROM_DAY}일째부터)`) : `${riskLabel(n)}${n && clueOn() ? ` · 행동마다 ${pctTxt(c)} · 밤 ${pctTxt(n)} · 성공 ${pctTxt(escapeSuccess(g))}` : ''}`}${g.escapeNear ? ' · <b>한 번 빠져나갔음 — 다음엔 끝</b>' : ''}</div>`; })() : ''}
    ${condSide(g)}
    ${b.stats.map((s) => bar(s, g.values[s.id])).join('')}
    ${talents.length ? `<div class="tdc-tal">${talents.map((t) => `<span title="${esc(ko(t, 'desc'))}">${esc(ko(t, 'name'))}</span>`).join('')}</div>` : ''}
  </div>
  <div class="tdc-log">${log}${busy && !translatingId ? '<div class="tdc-entry"><div class="tdc-dim">쓰는 중…</div></div>' : ''}</div>
</div>
${o.cmdHide ? '' : `<div class="tdc-cmds">${cmds}${toolCmds}${invItems.length ? '<div class="tdc-cat">가진 선물 · 약</div>' : ''}
  ${invItems.map((it) => `<button class="tdc-cmd item" data-a="item" data-k="${it.id}" ${busy || g.ended ? 'disabled' : ''} title="${esc(it.desc_ko)}"><span class="tdc-cmd-name">${esc(it.name_ko)} ×${store().inv[it.id]}<small class="tdc-cost ${it.kind === 'gift' ? '' : 'gain'}">${it.kind === 'gift' ? GIFT_COST : `+${it.amount ?? 50}`}</small></span><span class="tdc-cmd-sub">${esc(it.desc_ko)}</span></button>`).join('')}
</div>`}
${g.ended ? `<div class="tdc-free"><button class="tdc-btn danger" data-a="reset" ${busy ? 'disabled' : ''}>처음부터</button><button class="tdc-btn" data-a="switch" ${busy ? 'disabled' : ''}>첫 화면으로</button></div>` : ''}
<div class="tdc-free" ${g.ended ? 'hidden' : ''}><button class="tdc-tog" data-a="cmdhide" title="명령 버튼 ${o.cmdHide ? '펼치기' : '접기'}">${o.cmdHide ? '▴' : '▾'}</button><input id="tdc-free" value="${esc(drafts.free)}" placeholder="${g.ended ? '게임 끝' : '행동 지시'}" title="${g.ended ? '' : `직접 행동을 써요 (예: 우산을 씌워준다) · 반응 ${esc(freeOddsTxt(g))}`}" ${busy || g.ended ? 'disabled' : ''}><button class="tdc-btn tdc-primary" data-a="free" ${busy || g.ended ? 'disabled' : ''}>하기</button>${g.lang === 'en' ? `<button class="tdc-tog tdc-tog-txt ${o.autoTrans ? 'on' : ''}" data-a="autotrans" title="자동 번역 ${o.autoTrans ? '끄기' : '켜기'} — 켜 두면 글이 나오자마자 한글로 번역해요">번역${o.autoTrans ? ' 자동' : ''}</button>` : ''}</div>
${menuOpen ? renderMenu(g) : ''}`;
}

function renderMenu(g) {
    const o = store().options;
    const lock = busy ? 'disabled' : '';
    if (editOpen) {
        const text = drafts.json ?? JSON.stringify({ board: g.board, values: g.values }, null, 1);
        return `<div class="tdc-menu">
  <label>판 JSON (수치 이름·커맨드·조건을 직접 고칠 수 있어요${g.lang === 'en' ? '. 영어 판은 name이 AI에 보내는 이름, name_ko가 화면 이름' : ''})</label><textarea id="tdc-json" rows="14">${esc(text)}</textarea>
  <div class="tdc-row"><button class="tdc-btn tdc-primary" data-a="json-save" ${lock}>저장</button><button class="tdc-btn" data-a="json-close">닫기</button></div>
  ${busy ? '<p class="tdc-dim">글을 쓰는 중에는 저장할 수 없어요.</p>' : ''}
</div>`;
    }
    return `<div class="tdc-menu">
  ${lenControl()}
  ${g.board.mode === 'confine' ? `<label>캐릭터 성향 (위협·폭력에 대한 반응)</label><select id="tdc-temper">${g.board.temper ? '' : '<option value="" selected>아직 안 정함 (첫 행동 때 자동)</option>'}${Object.entries(TEMPERS).map(([k, v]) => `<option value="${k}" ${g.board.temper === k ? 'selected' : ''}>${v.ko}${g.board.temperAuto === k ? ' (자동 판정)' : ''}</option>`).join('')}</select>
  <p class="tdc-dim">반항적: 위협하면 오히려 탈출 의지가 올라요 · 겁많음: 공포가 크게 오르고 금방 꺾여요 · 침착함: 효과가 약해요. 첫 행동 때 캐릭터 카드를 보고 자동으로 정해요.</p>` : ''}
  <label>마음 여는 정도 (다정한 행동에 대한 반응)</label><select id="tdc-warmth">${g.board.warmth ? '' : '<option value="" selected>아직 안 정함 (첫 행동 때 자동)</option>'}${Object.entries(WARMTHS).map(([k, v]) => `<option value="${k}" ${g.board.warmth === k ? 'selected' : ''}>${v.ko}${g.board.warmthAuto === k ? ' (자동 판정)' : ''}</option>`).join('')}</select>
  <p class="tdc-dim">쌀쌀함: 호감이 0.6배 · 조심스러움: 0.8배 · 정 많음: 1.3배. 같은 행동을 하루에 반복하면 효과가 줄고, 경계가 높으면 잘 안 받아들여요.</p>
  <label>내 페르소나 (이 판)</label>${personaSelect(personaOf(g).id)}
  <p class="tdc-dim">판 중간에 바꾸면 다음 장면부터 적용돼요. 이전 장면과 요약에는 예전 이름이 남아 있어서 AI가 헷갈릴 수 있으니, 가능하면 처음 시작할 때 고르세요.</p>
  <label>쓸 AI 연결</label>${profileSelect('tdc-profile', o.profile, '실리 메인 API (지금 연결된 것)')}
  <label>AI에 보내는 양</label>${ctxSelect()}
  <label>프리셋 프롬프트 글</label>${presetSelect()}
  ${g.lang === 'en' ? transSettings() : ''}
  <div class="tdc-row">${store().admin ? `<button class="tdc-btn" data-a="edit" ${lock}>판 직접 고치기</button>` : ''}<button class="tdc-btn" data-a="switch" ${lock}>다른 캐릭터로</button></div>
  ${g.board.mode !== 'confine' && !g.ended ? `<div class="tdc-row"><button class="tdc-btn tdc-primary" data-a="endnow" ${lock}>여기서 끝내기 (엔딩 보기)</button></div>` : ''}
  <div class="tdc-row"><button class="tdc-btn danger" data-a="reset" ${lock}>처음부터</button><button class="tdc-btn" data-a="menu">닫기</button></div>
  ${busy ? '<p class="tdc-dim">글을 쓰는 중에는 일부 메뉴가 잠겨요.</p>' : ''}
</div>`;
}

// 장면 글: 실리 채팅과 같은 서식(마크다운·따옴표·사용자 정규식·CSS)으로 그린다. 실패하면 간단 서식.
function scene(t, extraClass = '') {
    t = stripLeadTitle(t); // 예전 장면·번역문 맨 앞의 [제목] 줄도 안 보이게
    const ch = currentChar();
    let html = null;
    try {
        const mf = ctx().messageFormatting;
        // messageId -1: 실제 채팅 메시지와 연결하지 않음(채팅을 건드리지 않게)
        if (typeof mf === 'function') html = mf(String(t ?? ''), ch?.name || '', false, false, -1);
    } catch (err) { console.warn('[10일 챌린지] 실리 서식 실패 — 간단 서식으로', err); }
    return `<div class="mes_text tdc-text ${extraClass}">${html ?? fmt(t)}</div>`;
}

function fmt(t) {
    // esc 뒤라서 곧은 따옴표는 &quot; 로 바뀌어 있음
    return esc(t).split(/\n{2,}/).map((p) => `<p>${p.replace(/\n/g, '<br>').replace(/(“[^”]*”|&quot;(?:(?!&quot;).)*&quot;)/g, '<q>$1</q>')}</p>`).join('');
}

// ───────────────────────── 동작 ─────────────────────────
const BUSY_BLOCKED = new Set(['restart', 'resetall', 'back', 'reending', 'buy', 'item', 'endnow', 'edit', 'json-save', 'reset', 'switch', 'basic', 'cmd', 'rest', 'free', 'reroll', 'retrans', 'trans-save', 'trans-default']);

async function onClick(e) {
    const btn = e.target.closest('[data-a]');
    if (!btn || btn.disabled) return;
    const a = btn.dataset.a;
    if (busy && BUSY_BLOCKED.has(a)) return;
    const ch = currentChar();
    if (!ch) return close();
    const g = getGame(ch.avatar);
    const o = store().options;
    switch (a) {
        case 'close': close(); break;
        case 'retry': games.delete(ch.avatar); render(); break;
        case 'menu': shopOpen = false; menuOpen = !menuOpen; editOpen = false; drafts.json = null; drafts.transPrompt = null; render(); break;
        case 'edit': if (!store().admin) break; editOpen = true; drafts.json = null; render(); break;
        case 'json-close': editOpen = false; drafts.json = null; render(); break;
        case 'json-save': if (g) saveJson(g, ch); break;
        case 'trans-save':
            o.transPrompt = (drafts.transPrompt ?? o.transPrompt).trim() || DEFAULT_TRANS_PROMPT;
            drafts.transPrompt = null; save(); toastr.success('번역 프롬프트를 저장했어요', '10일 챌린지'); render(); break;
        case 'trans-default':
            o.transPrompt = DEFAULT_TRANS_PROMPT; drafts.transPrompt = null; save(); render(); break;
        case 'orig': {
            const k = btn.dataset.k;
            if (showOrig.has(k)) showOrig.delete(k); else showOrig.add(k);
            render(); break;
        }
        case 'retrans': if (g) await doRetranslate(g, ch, btn.dataset.k); break;
        case 'reset':
            // 확장에 쌓인 이 캐릭터의 진행 기록만 지우고 첫 화면으로 (새 판은 '처음부터 시작'을 눌러야 시작)
            if (!confirm(`처음부터 할까요? 확장에 쌓인 ${ch.name}의 내용(장면·수치)이 초기화돼요. (되돌릴 수 없어요)\n실리 채팅은 건드리지 않아요.`)) return;
            menuOpen = false; editOpen = false; shopOpen = false; drafts.free = '';
            await removeGame(ch.avatar); picking = true; render();
            toastr.success(`${ch.name}의 내용을 초기화했어요`, '10일 챌린지'); break;
        case 'switch': picking = true; menuOpen = false; editOpen = false; render(); break;
        case 'back': if (g && !g.ended) { picking = false; render(); } break;
        case 'restart': {
            if (g && !g.ended && !confirm(`${ch.name}의 지금 진행(${g.day}일째)을 지우고 처음부터 할까요? (되돌릴 수 없어요)`)) return;
            menuOpen = false; editOpen = false; shopOpen = false; drafts.free = '';
            if (g) await removeGame(ch.avatar);
            await doSetup(ch); break;
        }
        case 'resetall': await resetAll(); break;
        case 'cmdjson-save': saveCmdJson(); break;
        case 'shopjson-save': saveShopJson(); break;
        case 'shopjson-reset': resetShopJson(); break;
        case 'cmdjson-reset': resetCmdJson(); break;
        case 'cmdjson-apply': applyCmdJson(ch, g); break;
        case 'fav': toggleFav(btn.dataset.kind === 'persona' ? 'persona' : 'char', btn.dataset.k); render(); break;
        case 'key': await enterKey(); break;
        case 'key-open': if (store().spicyKey) { drafts.keyOpen = !drafts.keyOpen; render(); } break;
        case 'spicy-toggle': { const m = store(); if (m.spicyKey) { m.spicy = !m.spicy; save(); render(); } break; }
        case 'adult': { const m = store(); m.adult ||= {}; if (m.adult[ch.avatar]) delete m.adult[ch.avatar]; else { m.adult[ch.avatar] = true; m.options.mode = 'confine'; } drafts.cmdJson = null; save(); render(); break; }
        case 'admin-off': adminOff(); break;
        case 'basic': await doSetup(ch); break;
        case 'cmd': if (g) await doCommand(g, ch, +btn.dataset.i); break;
        case 'rest': if (g) await doRest(g, ch); break;
        case 'cmdhide': { const o = store().options; o.cmdHide = !o.cmdHide; save(); render(); break; }
        case 'cmdinfo': { const o = store().options; o.cmdInfo = !o.cmdInfo; save(); render(); break; }
        case 'autotrans': {
            const o = store().options; o.autoTrans = !o.autoTrans; save(); render();
            toastr.info(o.autoTrans ? '자동 번역을 켰어요. 새 글이 나오면 바로 한글로 번역해요' : '자동 번역을 껐어요. 글 아래 번역 버튼으로 번역할 수 있어요', '10일 챌린지');
            if (o.autoTrans && g && !busy) { const last = [...g.log].reverse().find((e) => e.text); if (last && !last.ko) await autoTranslate(g, ch, last); }
            break;
        }
        case 'free': await doFree(); break;
        case 'reroll': if (g) await doReroll(g, ch); break;
        case 'shop': shopOpen = !shopOpen; menuOpen = false; editOpen = false; render(); break;
        case 'buy': buyItem(btn.dataset.k); break;
        case 'clue-toggle': { const o = store().options; o.hideClues = !o.hideClues; save(); render(); break; }
        case 'item': if (g) await useItem(g, ch, btn.dataset.k); break;
        case 'endnow': if (g) await doEndNow(g, ch); break;
        case 'reending': {
            // 엔딩 글이 실패했을 때만: 실패한 엔딩을 지우고 다시
            const last = g && g.log[g.log.length - 1];
            if (!last || last.ending !== 'pending' || g.reward) break;
            g.log.pop();
            await doEnding(g, ch, !!last.early);
            break;
        }
    }
}

function saveJson(g, ch) {
    try {
        const parsed = JSON.parse(root.querySelector('#tdc-json').value);
        if (!parsed || typeof parsed !== 'object') throw new Error('객체가 아니에요');
        const board = normalizeBoard(parsed.board ?? parsed, ch, g.lang, g.board.mode || 'free');
        const vals = {};
        for (const s of board.stats) vals[s.id] = clamp(Math.round(num(parsed.values?.[s.id], num(g.values[s.id], s.start))), smin(s), 100);
        g.board = board;
        g.values = vals;
        // 없어진 수치의 도달 기록 정리
        g.reached = g.reached.filter((k) => board.milestones.some((m) => `${m.stat}@${m.at}` === k));
        persist(g);
        editOpen = false; menuOpen = false; drafts.json = null;
        toastr.success('저장했어요', '10일 챌린지');
        render();
    } catch (err) { toastr.error(`JSON 형식이 틀렸어요: ${err.message}`, '10일 챌린지'); }
}

async function doSetup(ch) {
    const o = store().options;
    const lang = o.lang;
    const persona = personaOf(null);
    if (lang === 'en' && drafts.transPrompt !== null) { o.transPrompt = drafts.transPrompt.trim() || DEFAULT_TRANS_PROMPT; drafts.transPrompt = null; save(); }
    busy = true; render();
    let g;
    try {
        // 다른 기기에서 이미 판을 만들었는지 확인 (덮어쓰기 방지)
        const existing = await loadGame(ch.avatar);
        if (existing && existing.ended) await removeGame(ch.avatar); // 엔딩 본 판은 새로 시작
        else if (existing) {
            games.set(ch.avatar, existing); syncIndex(ch.avatar, existing);
            toastr.info('이 캐릭터는 이미 진행 중인 판이 있어서 그걸 불러왔어요.', '10일 챌린지');
            busy = false; picking = false; render();
            return;
        }
        const mode = modeFor(ch);
        const tpl = defaultTemplate(ch, lang, mode);
        const custom = customCmds(mode);
        if (custom) tpl.commands = custom; // 직접 고친 명령 버튼 목록
        const board = normalizeBoard(tpl, ch, lang, mode);
        // 관리자 모드: 시작 호감도를 정해 둔 값으로
        const adm = store();
        if (adm.admin && Number.isFinite(adm.adminAff)) for (const st of board.stats) if (!st.negative && isAffectionStat(st)) st.start = clamp(adm.adminAff, st.min ?? 0, 100);
        board.cmdVer = CMD_VER; board.costVer = COST_VER;
        if (o.noRelation) board.noRelation = true;
        if ((thrift() || o.noRelation) && !board.charBrief) {
            // 관계를 빼는 판은 정리본이 꼭 있어야 함 (없으면 카드 원문이 관계째 들어감)
            try { board.charBrief = await makeBrief(ch, persona, { noRelation: !!o.noRelation, words: thrift() ? 220 : 500 }); } catch (err) {
                if (o.noRelation) throw new Error(`관계를 뺀 캐릭터 정리본을 못 만들었어요 (${err.message})`);
                console.warn('[10일 챌린지] 캐릭터 정리 실패 — 카드 전체를 보내요', err);
            }
        }
        g = newGame(ch, board, lang, persona.id);
        games.set(ch.avatar, g);
        syncIndex(ch.avatar, g);
        selectChar(ch.avatar); picking = false;
        persist(g);
    } catch (err) {
        console.error('[10일 챌린지]', err);
        toastr.error(`${err.message}. 다시 눌러 주세요.`, '10일 챌린지');
        busy = false; render();
        return;
    }
    busy = false; render();
    await doOpening(g, ch);
}

// 첫 인사: 카드의 그리팅 대신, 성격대로 새로 만든 첫 장면
async function doOpening(g, ch) {
    const p = personaOf(g);
    const entry = newEntry(g, { kind: 'act', action: '첫 인사', actionAi: 'First greeting' });
    const confine = g.board.mode === 'confine';
    const header = `[Opening] The first scene of the game. Situation: ${g.board.premise}
${confine
        ? `${ch.name} has just woken up in the locked room, and ${p.name} comes in for the first time. Show how ${ch.name} reacts in their own personality and voice.`
        : `${ch.name} runs into the player (${p.name}) and greets them in their own personality and voice.`}
- Do not reference or imitate the card's first message (greeting) at all; create it from scratch.
- Keep the distance that fits the current stat levels. 1-3 paragraphs, centered on ${ch.name}'s dialogue.`;
    await narrate(g, ch, entry, header);
}

function newEntry(g, fields) {
    const entry = { id: uid(), day: g.day, slot: g.slot, ...fields };
    pushLog(g, entry);
    return entry;
}

async function narrate(g, ch, entry, header, extra = '') {
    entry.header = header; entry.extra = extra;
    busy = true; render();
    try {
        const { text, gist, outfit } = takeGist(await ai(narrationSystem(g, ch, !!entry.ending), narrationPrompt(g, header, extra), entry.ending ? clamp(narrTokens() + 3000, 1500, 16000) : narrTokens(), undefined, presetNamesOf(g, ch)));
        entry.text = stripStatusTail(stripLeadTitle(text)); entry.gist = gist; setOutfit(g, outfit);
        entry.error = null;
        entry.ko = ''; entry.koError = null;
        if (!entry.text) entry.error = 'AI가 빈 답을 줬어요';
    } catch (err) {
        console.error('[10일 챌린지]', err);
        entry.error = err.message || String(err);
    }
    busy = false; persist(g); render();
    if (!entry.ending) await autoTranslate(g, ch, entry); // 엔딩은 태그를 뗀 뒤에 번역
}

function pushLog(g, entry) {
    if (!entry.id) entry.id = uid();
    g.log.push(entry);
    if (g.log.length > LOG_KEEP) {
        const old = g.log.splice(0, g.log.length - LOG_KEEP);
        // 지워지는 기록도 엔딩용으로 한 줄씩 남겨 둔다 (글 전문은 버림)
        g.archive = [...(g.archive || []), ...old.filter((e) => e.kind !== 'day').map((e) => ({ kind: e.kind, day: e.day, slot: e.slot, action: e.action, actionAi: e.actionAi, result: e.result, gist: e.text ? gistOf(e) : '' }))].slice(-400);
    }
}

async function afterAction(g, ch, newDay) {
    if (!newDay) return;
    const prevDay = g.day - 1;
    let decay = '';
    const night = nightDrift(g); // 밤사이 수치 연동 (배고픔·청결이 쌓이기 전 상태 기준)
    const nr = applyDeltas(g, night.deltas);
    if (g.board.mode === 'confine') { const c = condOf(g); c.dirt = clamp(c.dirt + DIRT_PER_DAY, 0, 100); c.hunger = clamp(c.hunger + HUNGER_PER_DAY, 0, 100); }
    const guard = g.board.escape?.guard;
    if (guard && guard in g.values) {
        const before = g.values[guard];
        g.values[guard] = clamp(before - (owns('heavylock') ? Math.ceil(SECURITY_DECAY / 2) : SECURITY_DECAY), 0, 100);
        if (g.values[guard] !== before) decay = `, ${statKoName(g.board, guard)} ${g.values[guard] - before}`;
    }
    pushLog(g, { kind: 'day', day: g.day, slot: 0, action: `── ${g.day}일째 ──`, changes: `체력 +${g.lastRecovery ?? 0}${g.lastRecoveryPct ? ` (기본 ${NIGHT_BASE} + 남은 칸의 ${g.lastRecoveryPct}%)` : ''} → ${g.stamina}${decay}${nr.changes.length ? ` · 밤사이: ${describeChanges(g, nr.changes)}` : ''}${night.notes.length ? ` (${night.notes.join(', ')})` : ''}` });
    addEvents(g, { day: g.day, slot: 0 }, nr.events);
    persist(g); render();
    const sum = summarizeDay(g, ch, prevDay); // AI 줄에 들어가서 차례대로 실행됨
    if (g.board.dayLimit && g.day > g.board.dayLimit) {
        busy = true; render();
        await sum; // 마지막 날 요약까지 반영한 뒤 엔딩
        busy = false;
        await doEnding(g, ch);
    }
}

function addEvents(g, entry, events) {
    for (const m of events) pushLog(g, { kind: 'event', day: entry.day, slot: entry.slot, action: ko(m, 'title'), actionAi: `Milestone: ${m.title}`, changes: m.talent ? `소질 획득: ${ko(m.talent, 'name')}` : '' });
}

function eventHint(g, events) {
    return events.map((m) => `[Event] "${m.title}" — let this change show naturally in the scene.${m.talent ? ` (new trait: ${m.talent.name})` : ''}`).join('\n');
}

function receptiveText(score) {
    return score <= -30 ? 'strongly resistant' : score <= -10 ? 'resistant' : score < 10 ? 'neutral' : score < 30 ? 'receptive' : 'very receptive';
}

function actionHeader(g, entry, cmd, score) {
    const mood = score === undefined ? '' : `\n[Character's receptiveness to this, from their current stats] ${receptiveText(score)}${cmd.force ? ' (they cannot refuse it, but this shapes how they take it)' : ''}`;
    return `[Action] ${cmd.name} — ${cmd.desc}\n[Result] ${RESULT_EN[entry.result]}${mood}\n[Time] ${timeLabel(g, entry.day, entry.slot)}`;
}

// ───────────────────────── 감금 모드: 탈출 시도 ─────────────────────────
// 탈출 의지가 방 보안보다 높을수록 매 시간대마다 탈출을 시도할 확률이 오른다. 쉬는 동안은 1.5배.
function escapeChance(g, resting = false) {
    const e = g.board.escape;
    if (!e || g.ended || g.day < ESCAPE_FROM_DAY) return 0; // 탈출 시도는 5일째부터
    const will = g.values[e.stat] ?? 0, sec = g.values[e.guard] ?? 0;
    if (will < 35) return 0;
    // 이제 하루에 행동을 여러 번 하므로 행동마다는 낮게, 밤(하루 마치기)에 높게
    return clamp(((will - sec) / 120) * (resting ? 1.5 : 0.4) * (g.cond?.full ? 0.2 : g.cond?.bound ? 0.5 : 1), 0, resting ? 0.6 : 0.2);
}

function escapeSuccess(g) {
    const e = g.board.escape;
    const will = g.values[e.stat] ?? 0, sec = g.values[e.guard] ?? 0;
    const c = g.cond || {};
    const tied = c.full ? 0.25 : c.bound ? 0.6 : 1; // 묶여 있으면 나가도 멀리 못 감
    return clamp(0.15 + (will - sec) / 150, 0.1, 0.6) * (owns('cctv') ? 0.5 : 1) * tied * (c.gag ? 0.8 : 1) * (1 - painOf(g) / 200); // 아프면 멀리 못 감
}

// 탈출 판정 하루 전: 탈출 의지가 시도할 만큼 높으면 장면에 징후를 보여줌
function escapeSigns(g) {
    const e = g.board.escape;
    return !!e && g.board.mode === 'confine' && !g.ended && g.day === ESCAPE_FROM_DAY - 1 && (g.values[e.stat] ?? 0) >= 35 && (g.values[e.stat] ?? 0) > (g.values[e.guard] ?? 0) - 20;
}
function riskLabel(c) { return c <= 0 ? '없음' : c < 0.15 ? '낮음' : c < 0.35 ? '보통' : '높음'; }

// 탈출 시도가 일어나면 장면을 쓰고, 성공해서 게임이 끝났으면 true
async function maybeEscape(g, ch, resting = false) {
    const chance = escapeChance(g, resting);
    if (!chance || Math.random() >= chance) return false;
    const e = g.board.escape;
    const will = g.values[e.stat] ?? 0, sec = g.values[e.guard] ?? 0;
    const success = Math.random() < escapeSuccess(g);
    const p = personaOf(g);
    // 2단계 탈출: 처음 빠져나가면 문밖에서 붙잡힘 (경고). 그 뒤에 또 성공하면 진짜 탈출
    if (success && !g.escapeNear) {
        g.escapeNear = true;
        const deltas = { [e.guard]: -25 };
        if ('wariness' in g.values) deltas.wariness = 10;
        if ('fear' in g.values) deltas.fear = 5;
        const { changes, events } = applyDeltas(g, deltas);
        const entry = newEntry(g, { kind: 'act', action: '탈출 — 문밖에서 겨우 붙잡음 (다음엔 못 막아요)', actionAi: 'Escape (got out, barely caught)', changes: describeChanges(g, changes) + ' · 자물쇠가 망가짐' });
        await narrate(g, ch, entry, `[Event] ${ch.name} breaks out of the room — the lock gives way — and actually gets outside, but ${p.name} catches them at the last moment and drags them back in. It was very close. Write the breakout and the capture, shaped by ${ch.name}'s personality and current stat levels.\n[Time] ${timeLabel(g, entry.day, entry.slot)}`, eventHint(g, events));
        addEvents(g, entry, events);
        toastr.warning(`${ch.name}이(가) 방을 빠져나갔다가 겨우 붙잡혔어요. 한 번 더 빠져나가면 끝이에요.`, '10일 챌린지');
        persist(g); render();
        return false;
    }
    if (success) {
        g.ended = true;
        const entry = newEntry(g, { kind: 'act', action: '탈출 — 게임 오버', actionAi: 'Escape (game over)' });
        entry.ending = 'bad';
        await narrate(g, ch, entry, `[Event — game over] ${ch.name} attempts to escape and succeeds: they get out of the room and away from ${p.name}. Write the escape scene, shaped by ${ch.name}'s personality, the whole story so far and the current stat levels. This is the BAD ending. End with the ending's name in 【】.\n[Time] ${timeLabel(g, entry.day, entry.slot)}`);
        grantReward(g, entry, 'bad');
        persist(g); render();
        return true;
    }
    const deltas = { [e.stat]: -8, [e.guard]: 10 };
    for (const id of ['fear', 'wariness']) if (id in g.values) deltas[id] = id === 'fear' ? 8 : 5;
    const { changes, events } = applyDeltas(g, deltas);
    const entry = newEntry(g, { kind: 'act', action: '탈출 시도 — 붙잡음', actionAi: 'Escape attempt (caught)', changes: describeChanges(g, changes) });
    await narrate(g, ch, entry, `[Event] ${ch.name} attempts to escape the room, but ${p.name} catches them in time and gets them back inside. Write the attempt and how it is stopped, shaped by ${ch.name}'s personality and current stat levels.\n[Time] ${timeLabel(g, entry.day, entry.slot)}`, eventHint(g, events));
    addEvents(g, entry, events);
    persist(g); render();
    return false;
}

async function doCommand(g, ch, i) {
    const cmd = allCmds(g)[i];
    if (!cmd) return;
    await runCommand(g, ch, cmd);
}

async function runCommand(g, ch, cmd) {
    const cost = costOf(g, cmd); // 수치가 바뀌기 전 관계로 계산
    if (busy || g.ended || g.stamina < cost || missingTool(g, cmd) || spicyLocked(cmd)) return;
    await ensureTraits(g, ch);
    const { refused, crit, deltas, score } = rollCommand(g, cmd);
    if (isViolent(cmd) && g.board.mode === 'confine') temperShift(g, deltas);
    const kindNotes = kindShift(g, cmd, deltas, refused && !cmd.force);
    const r1 = applyDeltas(g, deltas);
    const drift = actionDrift(g, cmd, refused && !cmd.force);
    const r2 = applyDeltas(g, drift.deltas);
    const changes = mergeChanges(r1.changes, r2.changes), events = [...r1.events, ...r2.events];
    const ate = applyCond(g, cmd.cond, refused && !cmd.force);
    if (ate > 0) kindNotes.push(`먹고 기운 차림 (체력 +${ate})`);
    const entry = newEntry(g, { kind: 'act', action: ko(cmd, 'name'), actionAi: cmd.name, result: refused ? 'refused' : crit ? 'crit' : 'ok', changes: describeChanges(g, changes) + ([...kindNotes, ...drift.notes].length ? ` · ${[...kindNotes, ...drift.notes].join(', ')}` : '') });
    const newDay = advanceTime(g, refused ? Math.ceil(cost * REFUSED_COST) : cost);
    await narrate(g, ch, entry, actionHeader(g, entry, cmd, score), eventHint(g, events));
    addEvents(g, entry, events);
    persist(g); render();
    if (await maybeEscape(g, ch)) return;
    await afterAction(g, ch, newDay);
}

async function doRest(g, ch) {
    if (busy || g.ended) return;
    newEntry(g, { kind: 'rest', action: '하루 마치기', actionAi: 'The player ends the day and goes to sleep' });
    persist(g); render();
    if (await maybeEscape(g, ch, true)) return; // 밤에 틈을 노림
    const rec = nightRecovery(g);
    const before = g.stamina;
    g.stamina = clamp(g.stamina + rec.amount, 0, g.maxStamina);
    g.lastRecovery = g.stamina - before;
    g.lastRecoveryPct = rec.pct;
    g.day++; g.slot = 0;
    await afterAction(g, ch, true);
}

// 직접 입력 분류: 어떤 버튼과 비슷한지 + 관계에서 얼마나 큰 걸음인지 (아주 짧은 AI 호출)
// → 잠긴 버튼을 직접 입력으로 우회하거나, 목록에 없는 큰 행동을 쉽게 성공하는 걸 막는다
async function classifyFree(g, ch, text) {
    const cmds = allCmds(g).filter((c) => !missingTool(g, c) && !spicyLocked(c));
    const list = cmds.map((c, i) => `${i + 1}. ${c.name} — ${c.desc}`).join('\n');
    const out = await ai('You classify a player action in a text game. Output only the tag, nothing else.',
        `[Commands]\n${list}\n\n[Player's action — may be in Korean]\n${text}\n\n[Current relationship]\n${statusBlock(g)}\n\nReply with exactly one line: <<CMD n INT k>>\n- n: the number of the command this action is essentially the same as (or a variant of), or 0 if none.\n- k: how big a step this action is for ${ch.name} given the current relationship: 1 = casual/everyday, 2 = personal or intimate, 3 = very intimate, extreme or a huge ask.`, 60);
    const m = String(out || '').match(/CMD\s*(\d+)\D+?(\d)/i);
    if (!m) return { cmd: null, intensity: 1 };
    const n = +m[1];
    return { cmd: n >= 1 && n <= cmds.length ? cmds[n - 1] : null, intensity: clamp(+m[2] || 1, 1, 3) };
}

// 직접 입력의 판정용 가짜 명령: 비슷한 버튼의 조건·반응을 물려받고, 큰 행동이면 호감 조건이 붙는다
function freeJudgeCmd(g, cls) {
    const base = cls.cmd;
    const require = { ...(base?.require || {}) };
    const key = 'affection' in g.values ? 'affection' : g.board.stats.find((x) => !x.negative && x.id !== g.board.escape?.guard)?.id;
    const need = cls.intensity === 3 ? 60 : cls.intensity === 2 ? 30 : 0;
    if (key && need) require[key] = Math.max(require[key] || 0, need);
    return { react: base?.react || {}, require, force: !!base?.force };
}

async function doFree() {
    const ch = currentChar();
    const g = ch && getGame(ch.avatar);
    const text = drafts.free.trim();
    if (!g || !text || busy || g.ended) return;
    const fcost = freeCost(g);
    if (g.stamina < fcost) { toastr.info(`${ch.name}이(가) 너무 지쳤어요. 하루 마치기를 눌러 쉬게 해 주세요.`, '10일 챌린지'); return; }
    const en = g.lang === 'en';
    // 버튼처럼 성공·거절·대성공은 확장이 먼저 굴린다 (지금 수치 전체 분위기 기준). AI는 그 결과에 맞춰 쓰고, 어떤 수치가 움직일지만 고른다.
    await ensureTraits(g, ch);
    busy = true; render();
    let cls = { cmd: null, intensity: 1 };
    try { cls = await classifyFree(g, ch, text); } catch (err) { console.warn('[10일 챌린지] 직접 입력 분류 실패 — 일반 판정', err); }
    const noTool = missingTool(g, cls.cmd);
    if (noTool) { busy = false; render(); toastr.info(`${noTool.name_ko}이(가) 없어서 할 수 없어요. 상점에서 사 오세요.`, '10일 챌린지'); return; }
    const judge = freeJudgeCmd(g, cls);
    const odds = commandOdds(g, judge);
    const result = Math.random() < odds.refuse ? 'refused' : Math.random() < odds.crit ? 'crit' : 'ok';
    const like = cls.cmd ? ` (≈${ko(cls.cmd, 'name')})` : '';
    const step = cls.intensity >= 2 ? (cls.intensity === 3 ? ' · 아주 큰 걸음' : ' · 큰 걸음') : '';
    if (cls.cmd?.cond) applyCond(g, cls.cmd.cond, result === 'refused' && !cls.cmd.force);
    const entry = newEntry(g, { kind: 'act', action: `직접: ${text.slice(0, 60)}${like}${step}`, actionAi: text.slice(0, 200), free: true, result });
    const ids = g.board.stats.map((s) => `"${s.id}" (${s.name}${s.negative ? ', higher is worse' : ''})`).join(', ');
    const header = `[Action] What the player wrote${en ? ' (may be in Korean — understand it, but write the scene in English)' : ''}: ${text}
[Result — already decided by the game, you must follow it] ${RESULT_EN[result]}
[Character's receptiveness, from their current stats] ${receptiveText(odds.score)}
- "Refused": ${ch.name} refuses, resists or reacts badly. If it is something the player does alone or forces on them, it still happens, but it lands badly.
- "Great success": it lands far better than expected.
[Time] ${timeLabel(g, entry.day, entry.slot)}`;
    const tail = `After the scene, on the last line, judge how this action changes the stats, consistent with the result above, and append it (after the GIST line) in exactly this format (each value -${FREE_DELTA_CAP} to ${FREE_DELTA_CAP}, omit unchanged stats):\n<<STATS {"stat_id": number}>>\nStat ids: ${ids}`;
    entry.header = header;
    busy = true; render();
    try {
        const out = await ai(narrationSystem(g, ch), `${narrationPrompt(g, header)}\n\n${tail}`, narrTokens() + 200, undefined, presetNamesOf(g, ch));
        const { text: body, deltas } = parseStats(out);
        const clean = {};
        for (const [k, v] of Object.entries(deltas || {})) {
            const id = g.board.stats.find((s) => s.id === k || s.name === k || s.name_ko === k)?.id;
            if (id && Number.isFinite(+v)) clean[id] = clamp(Math.round(+v), -FREE_DELTA_CAP, FREE_DELTA_CAP);
        }
        // 굴린 결과에 맞춰 보정: 좋은 쪽 변화는 반응 배율, 거절이면 좋은 쪽 변화는 없애고 거부감이 남음
        const guard = g.board.escape?.guard;
        let anyBad = false;
        for (const [id, d] of Object.entries(clean)) {
            if (id === guard) continue; // 방 보안처럼 플레이어 쪽 수치는 그대로
            const st = g.board.stats.find((x) => x.id === id);
            const good = st.negative ? d < 0 : d > 0;
            if (!good) { anyBad = true; continue; }
            if (result === 'refused') clean[id] = 0;
            else clean[id] = Math.round(d * odds.mult * (result === 'crit' ? 1.5 : 1)) || Math.sign(d);
        }
        if (result === 'refused' && !anyBad) {
            const neg = g.board.stats.find((x) => x.negative && x.id !== guard && x.id !== g.board.escape?.stat);
            if (neg) clean[neg.id] = Math.round(rand(2, 5));
        }
        const gt = takeGist(body);
        entry.text = stripStatusTail(stripLeadTitle(gt.text)); entry.gist = gt.gist; setOutfit(g, gt.outfit);
        if (!entry.text) throw new Error('AI가 빈 답을 줬어요');
        const kindNotes = cls.cmd ? kindShift(g, cls.cmd, clean, result === 'refused') : [];
        const r1 = applyDeltas(g, clean);
        const drift = actionDrift(g, cls.cmd, result === 'refused');
        const r2 = applyDeltas(g, drift.deltas);
        const changes = mergeChanges(r1.changes, r2.changes), events = [...r1.events, ...r2.events];
        entry.changes = (describeChanges(g, changes) || '변화 없음') + ([...kindNotes, ...drift.notes].length ? ` · ${[...kindNotes, ...drift.notes].join(', ')}` : '');
        addEvents(g, entry, events);
        drafts.free = '';
    } catch (err) {
        console.error('[10일 챌린지]', err);
        entry.error = err.message || String(err); // 쓴 글은 입력칸에 남겨 둠
    }
    busy = false;
    const newDay = entry.error ? false : advanceTime(g, fcost);
    persist(g); render();
    await autoTranslate(g, ch, entry);
    if (!entry.error && await maybeEscape(g, ch)) return;
    await afterAction(g, ch, newDay);
}

async function doReroll(g, ch) {
    const entry = [...g.log].reverse().find((e) => e.kind === 'act');
    if (!entry || busy) return;
    if (entry.free || entry.action.startsWith('✏️')) { toastr.info('직접 쓴 행동은 다시 쓰기 대신 새로 입력해 주세요.', '10일 챌린지'); return; }
    const idx = g.log.indexOf(entry);
    const after = g.log.splice(idx + 1); // 이 장면 뒤 기록은 잠시 빼 둠
    const old = { text: entry.text, ko: entry.ko, koError: entry.koError };
    entry.text = '';
    const header = entry.header || `[Action] ${entry.actionAi || entry.action}\n[Result] ${RESULT_EN[entry.result] ?? ''}\n[Time] ${timeLabel(g, entry.day, entry.slot)}`;
    const extra = entry.extra || '';
    const again = '(Rewrite the same scene differently from before.)';
    await narrate(g, ch, entry, header, `${extra}\n${again}`.trim());
    entry.extra = extra;
    if (!entry.text && old.text && entry.error) Object.assign(entry, old); // 실패하면 예전 글 유지
    g.log.push(...after);
    persist(g); render();
}

async function doRetranslate(g, ch, id) {
    const entry = g.log.find((e) => e.id === id);
    if (!entry || busy) return;
    busy = true; render();
    await translateEntry(g, ch, entry);
    busy = false; persist(g); render();
}

// 엔딩 보상: 포인트 → 소지금 (페르소나 공통). 한 판에 한 번만.
function grantReward(g, entry, grade) {
    if (g.reward) return;
    const pts = ENDING_POINTS[grade] ?? ENDING_POINTS.normal;
    const m = store();
    m.points += pts;
    m.money += pts * WON_PER_POINT;
    save();
    g.reward = { grade, points: pts };
    syncIndex(g.avatar, g);
    entry.ending = grade;
    entry.action = ENDING_KO[grade];
    entry.changes = `+${pts}P (+${won(pts * WON_PER_POINT)}) · 소지금 ${won(m.money)}`;
    toastr.success(`${ENDING_KO[grade]} — ${pts}포인트, ${won(pts * WON_PER_POINT)}을 받았어요`, '10일 챌린지');
}

// 엔딩 등급은 수치로 정함 (AI는 그 등급에 맞춰 장면만 씀)
// 아이템 없이 하면 노말·배드가 대부분, 아이템을 잘 쓰면 굿이 나오도록
function endingGrade(g) {
    const v = (id) => g.values[id] ?? 0;
    if (g.board.mode === 'confine') {
        if (v('affection') >= GOOD_AFF && v('escape') <= 30 && v('wariness') <= 30 && !markOf(g, 'hate') && famOf(g) >= GOOD_FAM) return 'good'; // 스스로 남고 싶어함
        if (v('affection') >= 45 || v('resignation') >= 70 || (famOf(g) >= 50 && v('resignation') >= 50)) return 'normal'; // 정이 들었거나, 체념했거나, 몸이 익숙해져 반쯤 체념함
        return 'bad';
    }
    if (v('affection') >= 75 && (!('trust' in g.values) || v('trust') >= 60)) return 'good';
    if (v('affection') >= 45 || v('trust') >= 45) return 'normal';
    return 'bad';
}
const GRADE_EN = { good: 'GOOD — it ended about as well as this story could', normal: 'NORMAL — mixed; some things worked, some did not', bad: 'BAD — it went badly' };

// 지금까지 한 일 전체 (엔딩용)
function storyDigest(g) {
    return [...(g.archive || []), ...g.log].filter((e) => (e.kind === 'act' || e.kind === 'event' || e.kind === 'rest') && !e.ending)
        .map((e) => `- ${timeLabel(g, e.day, e.slot)}: ${e.actionAi || e.action}${e.result ? ` (${RESULT_EN[e.result]})` : ''}${e.gist || e.text ? ` — ${e.gist || gistOf(e)}` : ''}`).join('\n');
}

// 엔딩: AI가 지금까지의 진행 전체를 보고 장면을 쓰고, 굿/노말/배드 중 하나를 고른다
async function doEnding(g, ch, early = false) {
    g.ended = true;
    const entry = newEntry(g, { kind: 'act', action: '엔딩', actionAi: 'Ending', ending: 'pending', early });
    if (!early) { entry.day = g.day - 1; entry.slot = 3; }
    const p = personaOf(g);
    const grade = endingGrade(g);
    const situation = g.board.mode === 'confine'
        ? `${g.board.dayLimit} days have passed. On the morning of day ${g.board.dayLimit + 1}, ${p.name} unlocks the door and lets ${ch.name} go — the ${g.board.dayLimit} days are over and ${ch.name} is free to leave.`
        : early ? `The player has chosen to end the story here, on day ${g.day}.` : `The ${g.board.dayLimit} days are over.`;
    const header = `[Ending] ${situation}
Write the ending scene based on EVERYTHING that happened between ${ch.name} and ${p.name} in this playthrough — the story summary, the full list of actions below, the recent scenes and the current stat levels. Call back to specific moments from the story.

[Everything the player did, in order]
${storyDigest(g)}

[Ending grade — already decided by the game from the final stats, you must follow it] ${GRADE_EN[grade]}
${g.board.mode === 'confine' ? `What ${ch.name} does with their freedom is YOUR choice as the writer, decided from who they are, the final stat levels, the marks and the whole story. There is no list of allowed outcomes: imagine what this particular ${ch.name} would actually do next, however ordinary, strange or unexpected, and write that. Do not default to the happiest or the darkest option, and do not pick something just because it is a typical way such stories end. The grade is FIXED and decides the kind of ending: ${grade === 'good' ? 'GOOD = a HAPPY ending. Whatever they choose, it must end warmly and hopefully between them — the reader should finish it feeling glad.' : grade === 'bad' ? 'BAD = a BAD ending. Whatever they choose, it must end badly for the two of them — bitter, broken, frightening or lost; no reconciliation or happy turn.' : 'NORMAL = neither happy nor bad: a mixed, open or bittersweet ending, without a clear happy resolution or a clear disaster.'} Choose what they do within that.` : 'Write an ending that fits this grade and the final stat levels.'}
End the scene with a short, evocative title for this ending in 【】 (a real name for the ending, not just the grade). Then, on the very last line, write exactly this tag and nothing after it:
<<ENDING ${grade.toUpperCase()}>>`;
    await narrate(g, ch, entry, header);
    const m = String(entry.text || '').match(/<<\s*ENDING\s*[:=]?\s*(GOOD|NORMAL|BAD)\s*>*/i);
    if (m) entry.text = entry.text.slice(0, m.index).trim(); // 등급은 수치로 이미 정함
    if (entry.text) grantReward(g, entry, grade);
    persist(g); render();
    await autoTranslate(g, ch, entry);
}

// 전체 초기화: 모든 캐릭터의 진행 파일 + 소지금·포인트·물건
async function resetAll() {
    if (!confirm('모든 캐릭터의 챌린지 진행과 소지금·포인트·물건을 전부 지울까요? (되돌릴 수 없어요)\n연결·번역 같은 설정은 그대로 둬요.')) return;
    busy = true; render();
    const m = store();
    const avatars = new Set([...Object.keys(m.index), ...ctx().characters.filter(Boolean).map((x) => x.avatar)]);
    for (const a of avatars) await removeGame(a); // 없는 파일은 그냥 넘어감
    games.clear();
    m.index = {};
    m.money = START_MONEY; m.points = 0; m.inv = {};
    delete m.admin; delete m.adminPrev; delete m.adminAff;
    save();
    busy = false; picking = true; menuOpen = false; shopOpen = false; editOpen = false; drafts.free = '';
    toastr.success('전체 초기화했어요', '10일 챌린지');
    render();
}

// 자유 모드: 원할 때 끝내기
async function doEndNow(g, ch) {
    if (busy || g.ended) return;
    if (!confirm('여기서 이야기를 끝내고 엔딩을 볼까요? 끝내면 이 판은 더 진행할 수 없어요.')) return;
    menuOpen = false;
    await doEnding(g, ch, true);
}

// ───────────────────────── 상점 · 소지품 ─────────────────────────
function buyItem(id) {
    const it = shopItem(id);
    const m = store();
    if (!it) return;
    if ((it.kind === 'perk' || it.kind === 'tool') && owns(id)) return;
    if (m.money < it.price) { toastr.info('소지금이 모자라요', '10일 챌린지'); return; }
    m.money -= it.price;
    m.inv[id] = (m.inv[id] || 0) + 1;
    save(); render();
}

async function useItem(g, ch, id) {
    const it = shopItem(id);
    const m = store();
    if (!it || busy || g.ended || !owns(id) || it.kind === 'perk' || it.kind === 'tool') return;
    if (it.kind === 'potion') {
        m.inv[id]--; save();
        const amt = it.amount ?? 50;
        g.stamina = clamp(g.stamina + amt, 0, g.maxStamina);
        newEntry(g, { kind: 'rest', action: it.name_ko, actionAi: `The player drinks ${it.name}`, changes: `체력 +${amt}` });
        persist(g); render();
        return;
    }
    // 선물: 판에 있는 수치에만 효과. 하나도 안 맞으면 첫 좋은 수치에
    const effects = {};
    for (const [k, v] of Object.entries(it.effects)) if (k in g.values) effects[k] = v;
    if (!Object.keys(effects).length) {
        const first = g.board.stats.find((x) => !x.negative && x.id !== g.board.escape?.guard);
        if (first) effects[first.id] = 5;
    }
    const react = {};
    if ('affection' in g.values) react.affection = 1;
    if ('wariness' in g.values) react.wariness = -1;
    const cmd = { name: `Give a gift: ${it.name}`, name_ko: `선물: ${it.name_ko}`, desc: `The player gives ${ch.name} a gift: ${it.name.toLowerCase()}`, cost: GIFT_COST, require: {}, effects, react, force: false, item: true, ...(it.cond ? { cond: it.cond } : {}) };
    if (g.stamina < costOf(g, cmd)) { toastr.info(`${ch.name}이(가) 너무 지쳤어요. 하루 마치기를 눌러 쉬게 해 주세요.`, '10일 챌린지'); return; }
    m.inv[id]--; save();
    await runCommand(g, ch, cmd);
}

function renderShop() {
    const m = store();
    const row = (it) => {
        const have = m.inv[it.id] || 0;
        const sold = (it.kind === 'perk' || it.kind === 'tool') && have > 0;
        const kindTxt = it.kind === 'gift' ? '선물' : it.kind === 'potion' ? '약' : it.kind === 'tool' ? '도구' : '영구';
        return `<div class="tdc-shop-row">
  <div class="tdc-shop-info"><b>${esc(it.name_ko)}</b> <span class="tdc-dim">${kindTxt}${have && !sold ? ` · ${have}개 있음` : ''}</span><br><span class="tdc-dim">${esc(it.desc_ko)}</span></div>
  ${it.id === 'observe' && sold ? `<button class="tdc-btn ${m.options.hideClues ? '' : 'tdc-primary'}" data-a="clue-toggle" title="눌러서 단서 표시를 켜고 꺼요">${m.options.hideClues ? '꺼짐' : '켜짐'}</button>` : `<button class="tdc-btn ${sold ? '' : 'tdc-primary'}" data-a="buy" data-k="${it.id}" ${sold || m.money < it.price ? 'disabled' : ''}>${sold ? '보유' : won(it.price)}</button>`}
</div>`;
    };
    const groups = [['선물 · 약', (it) => it.kind === 'gift' || it.kind === 'potion'], ['도구 — 사면 명령 맨 아래에 버튼이 생겨요', (it) => it.kind === 'tool'], ['영구', (it) => it.kind === 'perk']];
    const rows = groups.map(([label, f]) => { const l = shopList().filter(f); return l.length ? `<div class="tdc-cat">${label}</div>${l.map(row).join('')}` : ''; }).join('');
    return `<div class="tdc-menu tdc-shop">
  <div class="tdc-row"><b style="flex:1">상점</b><span>소지금 <b>${won(m.money)}</b></span></div>
  <p class="tdc-dim">엔딩 포인트: 굿 ${ENDING_POINTS.good} · 노말 ${ENDING_POINTS.normal} · 배드 ${ENDING_POINTS.bad} (1포인트 = ${WON_PER_POINT}원). 지금까지 ${m.points}포인트. 소지금과 물건은 모든 페르소나·캐릭터가 같이 써요.</p>
  ${rows}
  ${shopEditor()}
  <div class="tdc-row"><button class="tdc-btn" data-a="shop">닫기</button></div>
</div>`;
}

const SHOP_FIELDS_HELP = 'id: 겹치지 않는 영어 이름 · kind: "gift"(선물) / "potion"(체력 물약) / "tool"(도구 — 한 번 사면 계속. commands: [{"name","name_ko","desc","desc_ko","cost","effects","react","force","cat"}] 로 이 도구로 쓸 명령을 같이 적으면 사는 순간 도구 칸에 버튼이 생김. 명령 편집에 "tool": id를 적어도 됨) / "perk"(영구 — observe·heavylock·cctv·bed만) · price: 가격(원) · name: AI에 보내는 이름(영어 권장) · name_ko: 보이는 이름 · desc_ko: 설명 · effects: 선물 효과 {"수치": 변화량} (판에 있는 수치에만 적용) · cond: 선물이 바꾸는 상태 {"feed": true} 먹임 / {"clean": "full"} 씻김 · amount: 물약 회복량';

function shopEditor() {
    const custom = Array.isArray(store().shopCustom) && normShop(store().shopCustom).length;
    const text = drafts.shopJson ?? `[\n${shopList().map((x) => '  ' + JSON.stringify(x)).join(',\n')}\n]`;
    return `<details class="tdc-group tdc-cmdedit" ${drafts.shopJson !== null ? 'open' : ''}><summary>상점 물품 고치기 (JSON)${custom ? ' · 직접 고친 목록 사용 중' : ''}</summary>
  <p class="tdc-dim">한 줄이 물품 하나예요. 줄을 지우면 빠지고, 복사해서 고치면 새 물품이 생겨요. 이미 산 물건은 목록에서 빼도 소지품에 남아 있지만 쓸 수 없게 돼요.<br>${esc(SHOP_FIELDS_HELP)}<br>수치 예: 감금 affection, wariness, fear, escape, resignation / 자유 affection, trust, comfort, stress</p>
  <textarea id="tdc-shopjson" rows="10" spellcheck="false">${esc(text)}</textarea>
  <div class="tdc-row"><button class="tdc-btn" data-a="shopjson-save">저장</button><button class="tdc-btn" data-a="shopjson-reset">기본값으로</button></div>
</details>`;
}

function saveShopJson() {
    let arr;
    try { arr = JSON.parse(drafts.shopJson ?? JSON.stringify(shopList())); } catch (err) { toastr.error(`JSON 형식이 틀렸어요: ${err.message}`, '10일 챌린지'); return; }
    if (!Array.isArray(arr)) { toastr.error('맨 바깥은 [ ] 목록이어야 해요', '10일 챌린지'); return; }
    const kept = normShop(arr);
    if (!kept.length) { toastr.error('쓸 수 있는 물품이 하나도 없어요. id·kind·effects를 확인해 주세요', '10일 챌린지'); return; }
    store().shopCustom = arr; drafts.shopJson = null; save(); render();
    toastr.success(`상점 물품 ${kept.length}개를 저장했어요${kept.length < arr.length ? ` (${arr.length - kept.length}개는 형식이 맞지 않아 빠져요)` : ''}`, '10일 챌린지');
}

function resetShopJson() {
    if (!confirm('상점 물품을 기본 목록으로 되돌릴까요?')) return;
    delete store().shopCustom; drafts.shopJson = null; save(); render();
}

// ───────────────────────── 시작 ─────────────────────────
function addMenuButton() {
    if (document.getElementById('tdc-menu-btn')) return;
    const menu = document.getElementById('extensionsMenu');
    if (!menu) return;
    const item = document.createElement('div');
    item.id = 'tdc-menu-btn';
    item.className = 'list-group-item flex-container flexGap5 interactable';
    item.tabIndex = 0;
    item.innerHTML = '<div class="fa-solid fa-hourglass-half extensionsMenuExtensionButton"></div><span>10일 챌린지</span>';
    item.addEventListener('click', open);
    menu.appendChild(item);
}

jQuery(async () => {
    store();
    addMenuButton();
    try {
        const { SlashCommandParser, SlashCommand } = ctx();
        if (!SlashCommandParser.commands?.challenge) {
            SlashCommandParser.addCommandObject(SlashCommand.fromProps({ name: 'challenge', callback: () => { open(); return ''; }, helpString: '10일 챌린지 창을 엽니다' }));
        }
    } catch { /* 슬래시 명령을 지원하지 않는 버전 */ }
    try { await migrateOldSaves(); } catch (err) { console.error('[10일 챌린지] 예전 진행 옮기기 실패', err); }
});
