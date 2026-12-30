// Simulation minimale des services Google Apps Script utilisés par Code.gs,
// pour tester le serveur et l'interface sans compte Google.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..', 'apps-script');
const zlib = require('zlib');

// Blob Apps Script : octets (signés ou non) ou texte.
function blob(x, name) {
  const buf = typeof x === 'string' ? Buffer.from(x, 'utf8') : Buffer.from(Array.from(x).map(v => v & 255));
  return {
    getName: () => name || null,
    getBytes: () => Array.from(buf),
    getDataAsString(cs) {
      const c = String(cs || 'UTF-8').toUpperCase();
      if (c === 'UTF-16LE') return buf.toString('utf16le');
      if (c === 'UTF-16BE') { const s = Buffer.from(buf); s.swap16(); return s.toString('utf16le'); }
      if (c === 'WINDOWS-1252' || c === 'ISO-8859-1') return buf.toString('latin1');
      return buf.toString('utf8');
    }
  };
}

// Utilities.unzip : lit le répertoire central d'un zip (méthodes « stocké » et « deflate »).
function unzip(buf) {
  let eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('Zip invalide');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extra = buf.readUInt16LE(p + 30), comment = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    out.push(blob(method === 8 ? zlib.inflateRawSync(raw) : raw, name));
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

function formatDate(date, tz, fmt) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(date).reduce((o, p) => (o[p.type] = p.value, o), {});
  return fmt.replace('yyyy', parts.year).replace('MM', parts.month).replace('dd', parts.day).replace('HH', parts.hour).replace('mm', parts.minute);
}

function makeSheet(name) {
  const sh = {
    name, data: [], frozen: 0,
    getName: () => name,
    getRange(r, c, nr, nc) {
      return {
        setNumberFormat() { return this; },
        setValues(vals) {
          if (vals.length !== nr || vals.some(v => v.length !== nc)) throw new Error('setValues: dimensions incorrectes');
          for (let i = 0; i < nr; i++) {
            sh.data[r - 1 + i] = sh.data[r - 1 + i] || [];
            for (let j = 0; j < nc; j++) sh.data[r - 1 + i][c - 1 + j] = String(vals[i][j]);
          }
          return this;
        }
      };
    },
    getDataRange() {
      const width = Math.max(0, ...sh.data.map(r => (r || []).length));
      return { getDisplayValues: () => sh.data.length ? sh.data.map(r => Array.from({ length: width }, (_, i) => (r && r[i]) || '')) : [[]] };
    },
    getLastRow: () => sh.data.length,
    clearContents() { sh.data = []; return sh; },
    setFrozenRows(n) { sh.frozen = n; }
  };
  return sh;
}

function createEnv(opts) {
  opts = opts || {};
  const codeFile = opts.codeFile || path.join(ROOT, 'Code.gs');
  const props = {};
  const spreadsheets = {};
  const triggers = [];
  const mails = [];
  const fetchMap = opts.fetchMap || {};
  const gmail = { messages: opts.messages || [] };
  const logs = [];
  const drive = { n: 0, files: {}, deleted: 0, fail: false };
  const update = { github: {}, calls: [], apiDisabled: false, currentManifest: fs.readFileSync(path.join(ROOT, 'appsscript.json'), 'utf8') };

  const ctx = {
    console,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => (k in props ? props[k] : null),
        setProperty: (k, v) => { props[k] = String(v); },
        deleteProperty: k => { delete props[k]; }
      })
    },
    SpreadsheetApp: {
      create(name) {
        const id = 'sheet_' + crypto.randomUUID();
        const sheets = [makeSheet('Sheet1')];
        const ss = {
          getId: () => id,
          getUrl: () => 'https://docs.google.com/spreadsheets/d/' + id,
          getSheetByName: n => sheets.find(s => s.name === n) || null,
          insertSheet(n) { const s = makeSheet(n); sheets.push(s); return s; },
          getSheets: () => sheets.slice(),
          deleteSheet(s) { sheets.splice(sheets.indexOf(s), 1); },
          _sheets: sheets, name
        };
        spreadsheets[id] = ss;
        return ss;
      },
      openById(id) { if (!spreadsheets[id]) throw new Error('not found'); return spreadsheets[id]; }
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Utilities: {
      getUuid: () => crypto.randomUUID(),
      sleep: ms => { gmail.slept = (gmail.slept || 0) + ms; },
      formatDate,
      base64DecodeWebSafe: s => {
        // Comme Apps Script : refuse ce qui n'est pas du base64 valide.
        if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*={0,2}$/.test(s) || s.length % 4) throw new Error('Impossible de décoder la chaîne.');
        return Array.from(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64'));
      },
      // Octets signés (-128..127) comme Apps Script.
      base64Decode: s => Array.from(Buffer.from(String(s), 'base64')).map(b => (b > 127 ? b - 256 : b)),
      newBlob: (x, type, name) => blob(x, name),
      unzip: b => unzip(Buffer.from(b.getBytes().map(v => v & 255)))
    },
    Session: {
      getScriptTimeZone: () => 'Europe/Paris',
      getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' })
    },
    ScriptApp: {
      getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/TEST/exec' }),
      getOAuthToken: () => 'TOKEN',
      getScriptId: () => 'SCRIPT_ID',
      AuthMode: { FULL: 'FULL' },
      AuthorizationStatus: { REQUIRED: 'REQUIRED', NOT_REQUIRED: 'NOT_REQUIRED' },
      getAuthorizationInfo: () => ({
        getAuthorizationStatus: () => (update.authRequired ? 'REQUIRED' : 'NOT_REQUIRED'),
        getAuthorizationUrl: () => 'https://script.google.com/macros/d/SCRIPT_ID/authorize'
      }),
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: t => { triggers.splice(triggers.indexOf(t), 1); },
      newTrigger(fn) {
        const t = { fn, every: null, getHandlerFunction: () => fn };
        const b = { timeBased: () => b, everyHours: h => { t.every = h + 'h'; return b; }, everyDays: d => { t.every = d + 'd'; return b; },
          atHour: h => { t.atHour = h; return b; }, create: () => { triggers.push(t); return t; } };
        return b;
      }
    },
    MailApp: { sendEmail: (to, subject, body) => mails.push({ to, subject, body }) },
    UrlFetchApp: {
      fetch(url, o) {
        o = o || {};
        // API Drive : conversion PDF → texte (on renvoie le contenu « PDF » envoyé).
        if (url.indexOf('https://www.googleapis.com/upload/drive/v3/files') === 0) {
          if (drive.fail) return { getResponseCode: () => 500, getContentText: () => 'err' };
          const raw = Buffer.from(o.payload).toString('utf8');
          if (!/multipart\/related; boundary=/.test(o.contentType) || o.headers.Authorization !== 'Bearer TOKEN') throw new Error('requête Drive invalide');
          const id = 'doc' + (++drive.n);
          drive.files[id] = raw.split('Content-Type: application/pdf\r\n\r\n')[1].split('\r\n--')[0];
          return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ id }) };
        }
        if (url === 'https://oauth2.googleapis.com/token') {
          update.tokenCalls = (update.tokenCalls || 0) + 1;
          if (update.tokenRevoked) return { getResponseCode: () => 400, getContentText: () => JSON.stringify({ error: { message: 'Token has been expired or revoked.' } }) };
          return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ access_token: 'CLASP_TOKEN' }) };
        }
        // Mise à jour : GitHub (branche stable) et API Apps Script.
        if (url.indexOf('https://raw.githubusercontent.com/') === 0) {
          const f = update.github[url.split('?')[0].replace(/^.*\/stable\//, '')];
          return f === undefined ? { getResponseCode: () => 404, getContentText: () => '404' } : { getResponseCode: () => 200, getContentText: () => f };
        }
        if (url.indexOf('https://script.googleapis.com/v1') === 0) {
          const call = { method: o.method || 'get', path: url.replace('https://script.googleapis.com/v1', ''), body: o.payload ? JSON.parse(o.payload) : null, auth: o.headers.Authorization };
          if (update.projectApiOff && call.auth === 'Bearer TOKEN') return { getResponseCode: () => 403, getContentText: () => JSON.stringify({ error: { message: 'Apps Script API has not been used in project 550380280550 before or it is disabled.' } }) };
          update.calls.push(call);
          if (update.noScope) return { getResponseCode: () => 403, getContentText: () => JSON.stringify({ error: { message: 'Request had insufficient authentication scopes.' } }) };
          if (update.apiDisabled) return { getResponseCode: () => 403, getContentText: () => JSON.stringify({ error: { message: 'User has not enabled the Apps Script API. Enable it by visiting https://script.google.com/home/usersettings' } }) };
          let res = {};
          if (call.method === 'get' && /\/content$/.test(call.path)) res = { files: [{ name: 'Code2', type: 'SERVER_JS', source: '...' }, { name: 'appsscript', type: 'JSON', source: update.currentManifest }] };
          if (call.method === 'post' && /\/versions$/.test(call.path)) res = { versionNumber: 7 };
          return { getResponseCode: () => 200, getContentText: () => JSON.stringify(res) };
        }
        const dm = url.match(/^https:\/\/www\.googleapis\.com\/drive\/v3\/files\/([^/?]+)(\/export)?/);
        if (dm) {
          if (o.method === 'delete') { delete drive.files[dm[1]]; drive.deleted++; return { getResponseCode: () => 204, getContentText: () => '' }; }
          return { getResponseCode: () => 200, getContentText: () => drive.files[dm[1]] };
        }
        const f = fetchMap[url];
        if (!f) return { getResponseCode: () => 404, getContentText: () => 'Not found' };
        const r = typeof f === 'function' ? f() : f;
        return { getResponseCode: () => r.code || 200, getContentText: () => r.body };
      }
    },
    Drive: {
      Files: {
        create(resource, blob) {
          if (drive.fail) throw new Error('Drive refuse');
          if (resource.mimeType !== 'application/vnd.google-apps.document') throw new Error('conversion attendue');
          const id = 'doc' + (++drive.n);
          drive.files[id] = Buffer.from(blob.getBytes()).toString('utf8');
          return { id };
        },
        remove(id) { delete drive.files[id]; drive.deleted++; }
      }
    },
    Gmail: {
      Users: {
        Messages: {
          list(user, o) {
            let msgs = gmail.messages.filter(m => /airbnb\.com|booking\.com/.test(m.from));
            if (/has:attachment/.test(o.q)) msgs = msgs.filter(m => m.attachment && /invoice|facture/i.test(m.subject));
            if (/subject:\(versement/.test(o.q)) msgs = msgs.filter(m => /versement|payout/i.test(m.subject));
            const after = (o.q.match(/after:(\d{4})\/(\d{2})\/(\d{2})/) || []);
            if (after.length) {
              const t = Date.UTC(+after[1], +after[2] - 1, +after[3]);
              msgs = msgs.filter(m => new Date(m.date).getTime() >= t);
            }
            return { messages: msgs.map(m => ({ id: m.id })) };
          },
          get(user, id, o) {
            gmail.gets = (gmail.gets || 0) + 1;
            if (gmail.quotaAfter !== undefined && gmail.gets > gmail.quotaAfter) {
              throw new Error("Échec de l'appel d'API vers gmail.users.messages.get avec l'erreur suivante : Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user'");
            }
            const m = gmail.messages.find(x => x.id === id);
            const msg = {
              id, internalDate: String(new Date(m.date).getTime()),
              payload: { headers: [{ name: 'From', value: m.from }, { name: 'Subject', value: m.subject }] }
            };
            if (o.format === 'full') {
              msg.payload.mimeType = 'multipart/mixed';
              msg.payload.parts = [{ mimeType: 'multipart/alternative', parts: [
                // Comme le vrai service avancé : octets déjà décodés (sauf si le test demande du base64).
                { mimeType: 'text/plain', body: { data: gmail.base64Bodies ? Buffer.from(m.body || '').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : Array.from(Buffer.from(m.body || '')) } },
                { mimeType: 'text/html', body: { data: gmail.base64Bodies ? Buffer.from('<p>html</p>').toString('base64').replace(/\+/g, '-').replace(/\//g, '_') : Array.from(Buffer.from(m.html || '<p>html</p>')) } }
              ] }];
              if (m.attachment) msg.payload.parts.push({ mimeType: 'application/pdf', filename: 'invoice-' + id + '.pdf', body: { attachmentId: 'att-' + id, size: 100 } });
            }
            return msg;
          },
          Attachments: {
            get(user, msgId, attId) {
              const m = gmail.messages.find(x => x.id === msgId);
              if (attId !== 'att-' + msgId) throw new Error('pièce jointe inconnue');
              return { data: gmail.base64Bodies ? Buffer.from(m.attachment).toString('base64').replace(/\+/g, '-').replace(/\//g, '_') : Array.from(Buffer.from(m.attachment)) };
            }
          }
        }
      }
    },
    HtmlService: {
      XFrameOptionsMode: { ALLOWALL: 'ALLOWALL', DEFAULT: 'DEFAULT' },
      createTemplate(src) { return this._tpl(() => src); },
      createTemplateFromFile(name) { return this._tpl(() => fs.readFileSync(path.join(ROOT, name + '.html'), 'utf8')); },
      _tpl(read) {
        const t = {
          evaluate() {
            const html = read().replace('<?!= bootJson ?>', t.bootJson);
            const out = { content: html, title: '', xfo: null, setTitle(x) { out.title = x; return out; }, addMetaTag() { return out; },
              setXFrameOptionsMode(m) { out.xfo = m; return out; }, getContent: () => html };
            return out;
          }
        };
        return t;
      }
    },
    Logger: { log: x => logs.push(x) },
    ContentService: {
      MimeType: { JSON: 'JSON', TEXT: 'TEXT' },
      createTextOutput(text) {
        const out = { mime: 'TEXT', getContent: () => text, setMimeType(m) { out.mime = m; return out; }, getMimeType: () => out.mime };
        return out;
      }
    }
  };
  // Date du jour figée pour les tests (FAKE_NOW), sinon la vraie date : les données de test datent d'octobre 2026.
  if (process.env.FAKE_NOW) {
    // L'horloge avance normalement à partir de FAKE_NOW (deux synchros n'ont jamais la même heure).
    const offset = Date.parse(process.env.FAKE_NOW) - Date.now();
    class FakeDate extends Date { constructor(...a) { if (a.length) super(...a); else super(Date.now() + offset); } static now() { return Date.now() + offset; } }
    ctx.Date = FakeDate;
  }
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(codeFile, 'utf8'), ctx, { filename: path.basename(codeFile) });
  // Les objets passent par JSON comme avec google.script.run.
  const json = x => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
  return {
    ctx, props, triggers, mails, fetchMap, gmail, logs, drive, update,
    api: (token, action, payload) => json(ctx.api(token, action, payload)),
    install: () => json(ctx.install()),
    sheet: name => { const ss = spreadsheets[props.sheetId]; return ss && ss.getSheetByName(name); }
  };
}

module.exports = { createEnv };
