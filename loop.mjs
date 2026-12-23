import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { chromium } from "playwright";

const ROOT = process.cwd();
const API_KEY = process.env.GEMINI_API_KEY || "";
const MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";
const TARGET_HTML = process.env.TARGET_HTML || "index.html";
const RIG_FILE = process.env.RIG_FILE || "rig-data.json";
const REF_IMAGE = process.env.REF_IMAGE || "ref.png";
const INSPECT_MODE = process.env.INSPECT_MODE || "inspect";
const INSPECT_POSE = process.env.INSPECT_POSE || "iseng";
const MAX_ROUNDS = Math.max(1, parseInt(process.env.MAX_ROUNDS || "4", 10));
const TARGET_SCORE = parseFloat(process.env.TARGET_SCORE || "8");
const COOLDOWN_MS = Math.max(5000, parseInt(process.env.COOLDOWN_MS || "15000", 10));

if (!API_KEY) { console.error("GAGAL: GEMINI_API_KEY belum diisi di GitHub Secrets."); process.exit(1); }
for (const reqFile of [TARGET_HTML, RIG_FILE, REF_IMAGE]) {
  if (!fs.existsSync(path.join(ROOT, reqFile))) {
    console.error(`GAGAL: File belum ada: ${reqFile}`);
    process.exit(1);
  }
}

const RIG_SPEC = fs.existsSync(path.join(ROOT, "rig-spec.json"))
  ? fs.readFileSync(path.join(ROOT, "rig-spec.json"), "utf8")
  : "{}";
const BASE_RIG = JSON.parse(fs.readFileSync(path.join(ROOT, RIG_FILE), "utf8"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function getMime(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return "image/png";
}

function parseJsonLoose(raw) {
  const s = String(raw || "").replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/\s*```$/i, "").trim();
  try { return JSON.parse(s); } catch {
    const a = s.indexOf("{"), b = s.lastIndexOf("}");
    if (a !== -1 && b > a) return JSON.parse(s.slice(a, b + 1));
    throw new Error("Gagal parse JSON dari respons Gemini.");
  }
}

function mergeSafe(base, cand, key = "") {
  if (typeof base === "number") {
    return typeof cand === "number" && Number.isFinite(cand) && Math.abs(cand) <= 1500 ? cand : base;
  }
  if (typeof base === "boolean") return typeof cand === "boolean" ? cand : base;
  if (typeof base === "string") {
    if (base.startsWith("#") && typeof cand === "string" && /^#[0-9a-fA-F]{6}$/.test(cand)) return cand;
    return base;
  }
  if (Array.isArray(base)) {
    if (!Array.isArray(cand) || cand.length !== base.length) return structuredClone(base);
    return base.map((item, i) => mergeSafe(item, cand[i], key));
  }
  if (base && typeof base === "object") {
    const out = {};
    for (const k of Object.keys(base)) out[k] = mergeSafe(base[k], cand?.[k], k);
    return out;
  }
  return base;
}

function sanitizeRig(cand) {
  const rig = mergeSafe(BASE_RIG, cand);
  rig.head.peciTilt = 0; // aturan terkunci: peci wajib lurus sejajar
  rig.head.peciW = clamp(rig.head.peciW, 80, 200);
  rig.head.peciH = clamp(rig.head.peciH, 30, 100);
  rig.head.eyeRx = clamp(rig.head.eyeRx, 18, 60);
  rig.head.eyeRy = clamp(rig.head.eyeRy, 20, 68);
  for (const p of Object.values(rig.poses || {})) {
    p.scale = clamp(p.scale, 0.45, 1.4);
    p.pupilR = clamp(p.pupilR, 2, 12);
    p.sarungW = clamp(p.sarungW, 70, 220);
    p.sarungH = clamp(p.sarungH, 35, 110);
  }
  return rig;
}

async function callGemini(parts, maxOutputTokens = 2048) {
  const url = `[https://generativelanguage.googleapis.com/v1beta/models/$](https://generativelanguage.googleapis.com/v1beta/models/$){encodeURIComponent(MODEL)}:generateContent?key=${encodeURIComponent(API_KEY)}`;
  const body = {
    contents: [{ parts }],
    generationConfig: { temperature: 0.25, responseMimeType: "application/json", maxOutputTokens }
  };
  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    if ((res.status === 429 || res.status === 503) && attempt === 1) {
      console.warn(`Rate limit (${res.status}), tunggu 25s...`);
      await sleep(25000);
      continue;
    }
    if (!res.ok) throw new Error(`Gemini HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = await res.json();
    const outParts = data?.candidates?.[0]?.content?.parts || [];
    const textPart = [...outParts].reverse().find((p) => !p.thought && typeof p.text === "string");
    const text = textPart?.text || outParts.map((p) => p.text || "").join("");
    if (!text) throw new Error("Respons Gemini kosong.");
    return parseJsonLoose(text);
  }
}

function startStaticServer() {
  const mime = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8", ".png": "image/png",
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml"
  };
  const server = http.createServer((req, res) => {
    const clean = decodeURIComponent((req.url || "/").split("?")[0]);
    const rel = clean === "/" ? TARGET_HTML : clean.replace(/^\/+/, "");
    const fp = path.resolve(ROOT, rel);
    if (!fp.startsWith(ROOT + path.sep) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
      res.writeHead(404); res.end("Not found"); return;
    }
    res.writeHead(200, { "Content-Type": mime[path.extname(fp).toLowerCase()] || "application/octet-stream" });
    fs.createReadStream(fp).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function renderRig(browser, port, rigObj, pngOut) {
  const page = await browser.newPage({ viewport: { width: 540, height: 960 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    const url = `[http://127.0.0.1](http://127.0.0.1):${port}/${encodeURIComponent(TARGET_HTML)}?rig=${encodeURIComponent(RIG_FILE)}`;
    await page.goto(url, { waitUntil: "load", timeout: 30000 });
    await page.waitForFunction(() => window.__rigReady === true, { timeout: 10000 }).catch(() => page.waitForTimeout(800));
    const b64 = await page.evaluate(({ rig, mode, pose }) => {
      if (typeof window.__setOptions === "function") window.__setOptions({ grid: false, jitter: false });
      if (typeof window.__setRigData === "function") window.__setRigData(rig);
      if (mode === "single" && typeof window.__setPose === "function") window.__setPose(pose);
      else if (typeof window.__setMode === "function") window.__setMode("inspect");
      const cv = document.querySelector("canvas");
      return cv ? cv.toDataURL("image/png").split(",")[1] : "";
    }, { rig: rigObj, mode: INSPECT_MODE, pose: INSPECT_POSE });
    if (!b64) errors.push("Canvas tidak ditemukan atau kosong.");
    else fs.writeFileSync(path.join(ROOT, pngOut), Buffer.from(b64, "base64"));
  } finally {
    await page.close();
  }
  return errors;
}

const refB64 = fs.readFileSync(path.join(ROOT, REF_IMAGE)).toString("base64");
const refMime = getMime(REF_IMAGE);

async function scoreImage(pngFile) {
  const outB64 = fs.readFileSync(path.join(ROOT, pngFile)).toString("base64");
  const prompt = [
    "Bandingkan Gambar 1 (referensi) dan Gambar 2 (render Canvas 2D bezierCurveTo prosedural).",
    "Nilai kemiripan proporsi kepala/badan, siluet, arah kepala 3/4, Peci Madinah lurus sejajar, mata besar menyatu, hidung 3-lobus, sarung lilit 3D, tangan 5 jari hitam, dan sandal jepit.",
    `Acuan rig: ${RIG_SPEC}`,
    'Kembalikan JSON tepat: {"score": number (0-10), "flaws": ["maks 4 cacat utama singkat"]}'
  ].join("\n");
  const res = await callGemini([
    { text: prompt },
    { inline_data: { mime_type: refMime, data: refB64 } },
    { inline_data: { mime_type: "image/png", data: outB64 } }
  ], 2048);
  return { score: clamp(Number(res?.score) || 0, 0, 10), flaws: Array.isArray(res?.flaws) ? res.flaws.slice(0, 4) : [] };
}

async function reviseRig(rigObj, pngFile, prevScore, flaws) {
  const outB64 = fs.readFileSync(path.join(ROOT, pngFile)).toString("base64");
  const prompt = [
    "Sesuaikan angka parameter JSON rig-data berikut agar render Gambar 2 jauh lebih mirip Gambar 1 (referensi).",
    "ATURAN KERAS:",
    "- JANGAN ubah struktur key, label, mouth.type, fx, atau nama sudut tangan/kaki.",
    "- head.peciTilt WAJIB 0 (peci lurus sejajar).",
    "- Fokus perbaiki rasio proporsi, posisi brow/lid/pupil/nose/mouth, sarungW/H/Flare, serta koordinat IK hand/foot.",
    `Skor sebelumnya: ${prevScore.toFixed(2)}/10`,
    `Cacat utama: ${JSON.stringify(flaws)}`,
    'Kembalikan JSON tepat: {"summary": "ringkasan 1 kalimat", "rig": <objek rig-data lengkap>}',
    "",
    "RIG SAAT INI:",
    JSON.stringify(rigObj)
  ].join("\n");
  return callGemini([
    { text: prompt },
    { inline_data: { mime_type: refMime, data: refB64 } },
    { inline_data: { mime_type: "image/png", data: outB64 } }
  ], 8192);
}

async function main() {
  const server = await startStaticServer();
  const { port } = server.address();
  const browser = await chromium.launch({ headless: true });
  const report = {
    model: MODEL, target_html: TARGET_HTML, rig_file: RIG_FILE,
    ref_image: REF_IMAGE, inspect_mode: INSPECT_MODE, target_score: TARGET_SCORE,
    rounds: [], best_score: 0, stopped_reason: ""
  };
  try {
    let bestRig = sanitizeRig(BASE_RIG);
    fs.writeFileSync(path.join(ROOT, "best-rig.json"), JSON.stringify(bestRig, null, 2));
    const baseErr = await renderRig(browser, port, bestRig, "out.png");
    if (baseErr.length) console.warn("Baseline warning:", baseErr);

    const baseEval = await scoreImage("out.png");
    let bestScore = baseEval.score, bestFlaws = baseEval.flaws;
    fs.writeFileSync(path.join(ROOT, "best_score.txt"), bestScore.toFixed(2));
    report.best_score = bestScore;
    report.rounds.push({ round: 0, score: bestScore, flaws: bestFlaws, status: "baseline" });
    console.log(`Baseline: ${bestScore.toFixed(2)}/10`, bestFlaws);

    if (bestScore >= TARGET_SCORE) {
      report.stopped_reason = "baseline_met_target";
    } else {
      for (let r = 1; r <= MAX_ROUNDS; r++) {
        console.log(`\n--- Putaran ${r}/${MAX_ROUNDS} ---`);
        await sleep(COOLDOWN_MS);
        try {
          const rev = await reviseRig(bestRig, "out.png", bestScore, bestFlaws);
          if (!rev?.rig || typeof rev.rig !== "object") {
            report.rounds.push({ round: r, status: "invalid_rig_rollback" });
            console.warn("JSON rig tidak valid, rollback."); continue;
          }
          const candRig = sanitizeRig(rev.rig);
          const candErr = await renderRig(browser, port, candRig, "candidate.png");
          if (candErr.length) {
            report.rounds.push({ round: r, status: "render_error_rollback", errors: candErr });
            console.warn("Render error, rollback:", candErr); continue;
          }
          await sleep(COOLDOWN_MS);
          const candEval = await scoreImage("candidate.png");
          if (candEval.score > bestScore) {
            bestScore = candEval.score; bestRig = candRig; bestFlaws = candEval.flaws;
            fs.writeFileSync(path.join(ROOT, "best-rig.json"), JSON.stringify(bestRig, null, 2));
            fs.writeFileSync(path.join(ROOT, "best_score.txt"), bestScore.toFixed(2));
            fs.copyFileSync(path.join(ROOT, "candidate.png"), path.join(ROOT, "out.png"));
            report.best_score = bestScore;
            report.rounds.push({ round: r, score: candEval.score, summary: rev.summary || "", flaws: candEval.flaws, status: "accepted" });
            console.log(`NAIK -> ${candEval.score.toFixed(2)}/10 (${rev.summary || "ok"})`);
          } else {
            report.rounds.push({ round: r, score: candEval.score, summary: rev.summary || "", flaws: candEval.flaws, status: "rollback" });
            console.log(`TURUN/TETAP (${candEval.score.toFixed(2)} <= ${bestScore.toFixed(2)}) -> rollback`);
          }
          if (bestScore >= TARGET_SCORE) { report.stopped_reason = "target_score_reached"; break; }
        } catch (err) {
          report.rounds.push({ round: r, status: "error_rollback", error: String(err.message || err) });
          console.warn(`Putaran ${r} gagal, rollback:`, err.message || err);
        }
      }
      if (!report.stopped_reason) report.stopped_reason = "max_rounds_reached";
    }
  } finally {
    const tmp = path.join(ROOT, "candidate.png");
    if (fs.existsSync(tmp)) fs.rmSync(tmp);
    fs.writeFileSync(path.join(ROOT, "report.json"), JSON.stringify(report, null, 2));
    await browser.close();
    server.close();
  }
  console.log(`\nSelesai. Best score: ${report.best_score.toFixed(2)}/10 (${report.stopped_reason})`);
}

main().catch((err) => { console.error("FATAL:", err); process.exit(1); });
