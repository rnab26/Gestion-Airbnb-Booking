'use strict';
process.env.FAKE_NOW = process.env.FAKE_NOW || '2026-10-27T10:00:00Z';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEnv } = require('./gas-mock');
const { messages, airbnbConfirmation } = require('./fixtures/emails');
const { AIRBNB_URL, BOOKING_URL, airbnbIcs, bookingIcs } = require('./fixtures/ical');

function setup(o) {
  o = o || {};
  const env = createEnv({ messages: JSON.parse(JSON.stringify(messages)) });
  env.fetchMap[AIRBNB_URL] = { body: airbnbIcs() };
  env.fetchMap[BOOKING_URL] = { body: bookingIcs() };
  const res = env.install();
  const owner = res.ownerUrl.split('k=')[1];
  if (o.withIcal !== false) {
    const s = env.api(owner, 'load').settings;
    env.api(owner, 'saveSettings', Object.assign({}, s, { icalAirbnb: AIRBNB_URL, icalBooking: BOOKING_URL }));
  }
  const data = o.noSync ? env.api(owner, 'load') : env.api(owner, 'sync');
  const manager = data.managerUrl.split('k=')[1];
  return { env, owner, manager, data };
}
const byKey = (d, k) => d.reservations.find(r => r.key === k);

// ---------- lecture des e-mails (fonctions pures) ----------
test('Airbnb : e-mail de confirmation réel → code, voyageur, dates, net, total', () => {
  const { ctx } = createEnv();
  const m = messages[0];
  const p = ctx.parseAirbnbConfirmation_(m.subject, m.body, '2026-09-09');
  assert.deepEqual(JSON.parse(JSON.stringify(p)), { code: 'HMTEST0001', guest: 'Jean Dupont', checkin: '2026-10-25', checkout: '2026-10-29',
    guestsText: '3 adultes', guestsCount: '3', location: '', amountNet: '412.3', paidByGuest: '590', commission: '77.7' });
  const p2 = ctx.parseAirbnbConfirmation_(messages[1].subject, messages[1].body, '2026-05-11');
  assert.equal(p2.guestsCount, '3');
  assert.equal(p2.checkout, '2026-06-02');
  const p3 = ctx.parseAirbnbConfirmation_(messages[2].subject, messages[2].body, '2026-05-20');
  assert.equal(p3.amountNet, '1204.5', 'montant avec espace des milliers');
});

test('Airbnb : année déduite quand le séjour passe en janvier', () => {
  const { ctx } = createEnv();
  const body = airbnbConfirmation({ first: 'A', last: 'B', code: 'HMYEAR0001', arrLine: '30 DÉC.', datesLine: 'mer. 30 déc. sam. 2 janv.', guests: '1 adulte', earn: '100,00', total: '120,00' });
  const p = ctx.parseAirbnbConfirmation_('Réservation confirmée : A B arrive le 30 déc.', body, '2026-11-02');
  assert.equal(p.checkin, '2026-12-30');
  assert.equal(p.checkout, '2027-01-02');
  const q = ctx.parseAirbnbConfirmation_('Réservation confirmée : A B arrive le 30 déc.', body.replace('mer. 30 déc. sam. 2 janv.', 'sam. 2 janv. lun. 4 janv.'), '2026-12-20');
  assert.equal(q.checkin, '2027-01-02');
});

test('Airbnb : sujets d’annulation et d’e-mails à ignorer', () => {
  const { ctx } = createEnv();
  assert.equal(ctx.parseAirbnbCancellationSubject_('Annulation de la réservation HM8M2YSCJH (12–14 juin 2026)'), 'HM8M2YSCJH');
  assert.equal(ctx.isAirbnbConfirmationSubject_('Confirmation : voici votre reçu Airbnb pour votre voyage du 28 mai – 1 juin'), false);
  assert.equal(ctx.isAirbnbConfirmationSubject_('Réservation confirmée : Jean Dupont arrive le 25 oct.'), true);
  assert.equal(ctx.parseAirbnbCancellationSubject_('Resolution Center CLA-A9EANCTERK Escalated for Reservation HMF8JTDKW4'), '');
});

test('Booking : sujets réels → numéro, date d’arrivée, type', () => {
  const { ctx } = createEnv();
  const j = x => JSON.parse(JSON.stringify(x));
  assert.deepEqual(j(ctx.parseBookingSubject_('Booking.com - Nouvelle réservation ! (7100000001, mercredi 4 novembre 2026)')),
    { type: 'new', number: '7100000001', date: '2026-11-04', guest: '' });
  assert.deepEqual(j(ctx.parseBookingSubject_('Booking.com - Réservation annulée ! (7100000002, samedi 21 novembre 2026)')),
    { type: 'cancel', number: '7100000002', date: '2026-11-21', guest: '' });
  assert.equal(ctx.parseBookingSubject_('Booking.com - Votre attention est requise : Martin Lucas (7100000004)').guest, 'Martin Lucas');
  assert.equal(ctx.parseBookingSubject_('Booking.com - New booking! (7100000001, Wednesday, 4 November 2026)').date, '2026-11-04');
  assert.equal(ctx.parseBookingSubject_('Booking.com - Souhaitez-vous continuer à faire partie de notre programme Partenaires Préférés ?').number, '');
});

test('Montants : formats français et anglais', () => {
  const { ctx } = createEnv();
  assert.equal(ctx.parseAmount_('412,30 €'), 412.3);
  assert.equal(ctx.parseAmount_('1 204,50'), 1204.5);
  assert.equal(ctx.parseAmount_('1 204,50'), 1204.5);
  assert.equal(ctx.parseAmount_('1,204.50'), 1204.5);
  assert.equal(ctx.parseAmount_('450'), 450);
  assert.equal(ctx.parseAmount_('-10,25 €'), -10.25);
  assert.equal(ctx.parseAmount_('abc'), null);
});

test('iCal : lignes repliées, dates, résumé', () => {
  const { ctx } = createEnv();
  const ev = JSON.parse(JSON.stringify(ctx.parseIcs_(airbnbIcs())));
  assert.equal(ev.length, 3);
  assert.equal(ev[0].start, '2026-10-25');
  assert.equal(ev[0].end, '2026-10-29');
  assert.match(ev[0].description, /HMTEST0001\nPhone Number/);
});

// ---------- installation et accès ----------
test('Installation : base, liens, déclencheur, e-mail du lien', () => {
  const env = createEnv();
  const res = env.install();
  assert.match(res.directUrl, /^https:\/\/script\.google\.com\/macros\/s\/TEST\/exec\?k=[0-9a-f]{64}$/);
  assert.equal(res.ownerUrl, 'https://rnab26.github.io/Gestion-Airbnb-Booking/#' + res.directUrl, 'lien via l’application installable');
  assert.equal(env.ctx.doGet({ parameter: {} }).xfo, 'ALLOWALL', 'affichable dans l’application');
  const sync = env.triggers.filter(t => t.fn === 'syncAll');
  assert.equal(sync.length, 1);
  assert.equal(sync[0].every, '1h');
  assert.equal(env.triggers.filter(t => t.fn === 'autoUpdate').length, 1);
  assert.equal(env.mails.length, 1);
  assert.ok(env.mails[0].body.includes(res.ownerUrl));
  assert.ok(env.sheet('Reservations') && env.sheet('Notes') && env.sheet('Journal'));
  assert.throws(() => env.install(), /Déjà installé/);
});

test('Accès : mauvais lien refusé, gestionnaire limitée à ses actions', () => {
  const { env, manager } = setup();
  assert.throws(() => env.api('mauvais', 'load'), /Lien invalide/);
  assert.throws(() => env.api('', 'load'), /Lien invalide/);
  for (const a of ['saveReservation', 'saveSettings', 'sync', 'regenerateManagerLink', 'deleteReservation']) {
    assert.throws(() => env.api(manager, a, {}), /Action non autorisée/, a);
  }
  const page = env.ctx.doGet({ parameter: { k: 'mauvais' } }).getContent();
  assert.ok(page.includes('"mode":"invalid"'));
  const mpage = env.ctx.doGet({ parameter: { k: manager } }).getContent();
  assert.ok(mpage.includes('"mode":"manager"'));
});

// ---------- synchronisation ----------
test('Synchro complète : e-mails + iCal fusionnés correctement', () => {
  const { data } = setup();
  const keys = data.reservations.map(r => r.key).sort();
  assert.deepEqual(keys, ['airbnb-block:2026-11-25_2026-11-27', 'airbnb:HMTEST0001', 'airbnb:HMTEST0002', 'airbnb:HMTEST0003', 'airbnb:HMTEST0004',
    'booking-ical:2026-12-20_2026-12-23', 'booking-ical:2027-01-05_2027-10-22', 'booking:7100000001', 'booking:7100000002', 'booking:7100000003']);
  const a1 = byKey(data, 'airbnb:HMTEST0001');
  assert.equal(a1.net, 412.3);
  assert.equal(a1.guest, 'Jean Dupont');
  assert.equal(a1.checkout, '2026-10-29');
  assert.equal(byKey(data, 'airbnb:HMTEST0003').status, 'cancelled');
  assert.equal(byKey(data, 'airbnb:HMTEST0004').origin, 'ical');
  const b1 = byKey(data, 'booking:7100000001');
  assert.equal(b1.checkin, '2026-11-04');
  assert.equal(b1.checkout, '2026-11-07', 'départ récupéré dans l’iCal Booking');
  assert.equal(b1.missingAmount, true);
  assert.equal(byKey(data, 'booking:7100000002').status, 'cancelled');
  assert.equal(byKey(data, 'booking:7100000003').checkout, '2026-11-18');
  assert.ok(data.lastSync.ok, data.lastSync.message);
  assert.deepEqual(data.overlaps, []);
  // « Not available » Airbnb = dates bloquées (gris) ; dates Airbnb réimportées dans Booking : rien de plus.
  assert.equal(data.reservations.filter(r => r.checkin === '2026-11-25').map(r => r.status).join(), 'blocked');
  assert.equal(data.reservations.filter(r => r.checkin === '2026-10-25').length, 1);
});

test('Synchro relancée : rien ne change (idempotente)', () => {
  const { env, owner, data } = setup();
  const again = env.api(owner, 'sync');
  assert.match(again.lastSync.message, /^0 nouvelle\(s\), 0 mise\(s\) à jour, 0 annulée\(s\)/);
  assert.deepEqual(again.reservations.map(r => r.key + r.updatedAt), data.reservations.map(r => r.key + r.updatedAt));
});

test('Revenus : Airbnb net, Booking brut − commission, répartition par nuit', () => {
  const { env, owner, data } = setup();
  const oct = data.stats['2026'].months[9];
  assert.equal(oct.revenue, 412.3);
  assert.equal(oct.nights, 4);
  const b1 = byKey(data, 'booking:7100000001');
  let d = env.api(owner, 'saveReservation', Object.assign({}, b1, { amountGross: '450' }));
  const nb = byKey(d, 'booking:7100000001');
  // 450 − 17 % (76,50) − 1,4 % de frais sur 489,89 (450 + 39,89 de taxe de séjour) = 6,86
  assert.equal(nb.net, 366.64);
  assert.equal(nb.expected, 406.53, 'versement attendu = net + taxe de séjour');
  assert.equal(d.stats['2026'].months[10].revenue, 366.64);
  // Changer la commission recalcule partout.
  d = env.api(owner, 'saveSettings', Object.assign({}, d.settings, { bookingCommissionPct: '20' }));
  assert.equal(byKey(d, 'booking:7100000001').net, 360);
  // La saisie est protégée contre la synchro suivante.
  d = env.api(owner, 'sync');
  assert.equal(byKey(d, 'booking:7100000001').amountGross, '450');
  // Annulée : ne compte plus, sauf si « payée quand même ».
  const a1 = byKey(d, 'airbnb:HMTEST0001');
  d = env.api(owner, 'saveReservation', Object.assign({}, a1, { status: 'cancelled', keepRevenue: false }));
  assert.equal(d.stats['2026'].months[9].revenue, 0);
  d = env.api(owner, 'saveReservation', Object.assign({}, byKey(d, 'airbnb:HMTEST0001'), { keepRevenue: true }));
  assert.equal(d.stats['2026'].months[9].revenue, 412.3);
});

test('Séjour à cheval sur deux mois : revenu réparti par nuit', () => {
  const { env, owner } = setup({ withIcal: false });
  const d = env.api(owner, 'saveReservation', { guest: 'Direct', checkin: '2026-01-30', checkout: '2026-02-03', amountGross: '400', status: 'confirmed', source: 'direct' });
  assert.equal(d.stats['2026'].months[0].revenue, 200);
  assert.equal(d.stats['2026'].months[1].revenue, 200);
  assert.equal(d.stats['2026'].months[0].nights, 2);
});

test('Réservation directe : créer, modifier, supprimer ; synchronisée : masquer, réafficher', () => {
  const { env, owner } = setup();
  let d = env.api(owner, 'saveReservation', { guest: 'Ami', checkin: '2027-01-10', checkout: '2027-01-12', amountGross: '200', status: 'confirmed', source: 'direct' });
  const r = d.reservations.find(x => x.guest === 'Ami');
  assert.equal(r.net, 200);
  d = env.api(owner, 'saveReservation', Object.assign({}, r, { guest: 'Ami Paul' }));
  assert.ok(d.reservations.find(x => x.guest === 'Ami Paul'));
  d = env.api(owner, 'deleteReservation', { id: r.id });
  assert.ok(!d.reservations.find(x => x.id === r.id));
  const a2 = byKey(d, 'airbnb:HMTEST0002');
  d = env.api(owner, 'deleteReservation', { id: a2.id });
  assert.equal(byKey(d, 'airbnb:HMTEST0002').hidden, '1');
  d = env.api(owner, 'sync');
  assert.equal(byKey(d, 'airbnb:HMTEST0002').hidden, '1', 'reste masquée après synchro');
  d = env.api(owner, 'restoreReservation', { id: a2.id });
  assert.equal(byKey(d, 'airbnb:HMTEST0002').hidden, '');
});

test('Validations : dates et montants invalides refusés avec un message clair', () => {
  const { env, owner, data } = setup({ withIcal: false });
  assert.throws(() => env.api(owner, 'saveReservation', { checkin: '', status: 'confirmed' }), /Date d'arrivée/);
  assert.throws(() => env.api(owner, 'saveReservation', { checkin: '2026-05-05', checkout: '2026-05-04' }), /départ doit être après/);
  assert.throws(() => env.api(owner, 'saveReservation', { checkin: '2026-05-05', amountGross: 'beaucoup' }), /montant invalide/);
  assert.throws(() => env.api(owner, 'saveSettings', Object.assign({}, data.settings, { bookingCommissionPct: '99' })), /entre 0 et 60/);
  assert.throws(() => env.api(owner, 'saveSettings', Object.assign({}, data.settings, { icalAirbnb: 'http://x' })), /https/);
  assert.throws(() => env.api(owner, 'saveSettings', Object.assign({}, data.settings, { checkinTime: '25:00' })), /HH:MM/);
  assert.throws(() => env.api(owner, 'saveNote', { date: '2026-05-05', text: '   ' }), /vide/);
});

test('Revenir aux valeurs synchronisées', () => {
  const { env, owner, data } = setup();
  const a1 = byKey(data, 'airbnb:HMTEST0001');
  let d = env.api(owner, 'saveReservation', Object.assign({}, a1, { amountNet: '10' }));
  assert.equal(byKey(d, 'airbnb:HMTEST0001').net, 10);
  assert.deepEqual(byKey(d, 'airbnb:HMTEST0001').lockedFields, ['amountNet']);
  d = env.api(owner, 'resetReservation', { id: a1.id });
  assert.equal(byKey(d, 'airbnb:HMTEST0001').net, 412.3);
  assert.deepEqual(byKey(d, 'airbnb:HMTEST0001').lockedFields, []);
  assert.equal(d.reservations.length, data.reservations.length, 'pas de doublon après relecture des e-mails');
});

test('Calendrier injoignable : erreur affichée, aucune réservation perdue', () => {
  const { env, owner, data } = setup();
  env.fetchMap[BOOKING_URL] = { code: 500, body: 'oops' };
  const d = env.api(owner, 'sync');
  assert.equal(d.lastSync.ok, false);
  assert.match(d.lastSync.message, /Calendrier Booking : le lien répond 500/);
  assert.equal(d.reservations.length, data.reservations.length);
});

test('Booking : dates disparues de l’iCal retirées ; e-mail arrivé après : saisies conservées', () => {
  const { env, owner, data } = setup();
  // Note saisie sur la réservation vue seulement dans l'iCal
  const ph = byKey(data, 'booking-ical:2026-12-20_2026-12-23');
  env.api(owner, 'saveReservation', Object.assign({}, ph, { note: 'client fidèle', amountGross: '300' }));
  // L'e-mail Booking arrive ensuite pour ces dates
  env.gmail.messages.push({ id: 'b9', from: 'noreply@booking.com', date: new Date().toISOString(), subject: 'Booking.com - Nouvelle réservation ! (7000000001, dimanche 20 décembre 2026)', body: '' });
  let d = env.api(owner, 'sync');
  assert.ok(!byKey(d, 'booking-ical:2026-12-20_2026-12-23'), 'plus de doublon');
  const real = byKey(d, 'booking:7000000001');
  assert.equal(real.checkout, '2026-12-23');
  assert.equal(real.note, 'client fidèle');
  assert.equal(real.amountGross, '300');
  // Dates sans e-mail qui disparaissent du calendrier : retirées
  env.fetchMap[BOOKING_URL] = { body: bookingIcs({ withoutPlaceholder: true }) };
  d = env.api(owner, 'sync');
  assert.ok(byKey(d, 'booking:7000000001'), 'une réservation connue par e-mail n’est jamais effacée');
});

test('Double réservation détectée', () => {
  const { env, owner } = setup();
  const d = env.api(owner, 'saveReservation', { guest: 'Doublon', checkin: '2026-10-27', checkout: '2026-10-30', status: 'confirmed', source: 'direct' });
  assert.equal(d.overlaps.length, 1);
});

// ---------- page gestionnaire ----------
test('Gestionnaire : aucun montant, aucun code, aucune note privée (filtré serveur)', () => {
  const { env, owner, manager, data } = setup();
  env.api(owner, 'saveReservation', Object.assign({}, byKey(data, 'airbnb:HMTEST0001'), { note: 'SECRET-PRIVE', sharedNote: 'Lit bébé' }));
  env.api(owner, 'saveNote', { date: '2026-10-28', text: 'Note privée proprio', visible: false });
  env.api(owner, 'saveNote', { date: '2026-10-29', text: 'Changer les draps', visible: true });
  const m = env.api(manager, 'load');
  const raw = JSON.stringify(m);
  for (const forbidden of ['412.3', 'HMTEST', 'SECRET-PRIVE', 'Note privée proprio', 'amountNet', 'amountGross', 'paidByGuest', 'Dupont', 'icalAirbnb', 'bookingCommissionPct']) {
    assert.ok(!raw.includes(forbidden), 'fuite : ' + forbidden);
  }
  assert.ok(raw.includes('Changer les draps'));
  const r = m.reservations.find(x => x.checkin === '2026-10-25');
  assert.equal(r.guest, 'Jean');
  assert.equal(r.sharedNote, 'Lit bébé');
  assert.equal(r.guestsText, '3 adultes');
  assert.ok(!m.reservations.some(x => x.checkin === '2026-11-21'), 'annulée absente');
});

test('Calendrier : jours non réservables (trop courts) et fermés, classés sur le serveur', () => {
  const { ctx } = createEnv();
  const R = (checkin, checkout, o) => Object.assign({ checkin, checkout, status: 'confirmed', hidden: '', origin: 'email' }, o || {});
  const rows = [
    R('2026-11-01', '2026-11-05'), R('2026-11-06', '2026-11-10'),                  // trou d'1 nuit (le 5)
    R('2026-11-10', '2026-11-11', { status: 'blocked', origin: 'ical' }),          // préparation collée au séjour
    R('2026-11-20', '2026-11-22'),
    R('2026-11-25', '2026-11-28', { status: 'blocked', origin: 'ical' }),          // fermé (pas collé à un séjour)
    R('2026-11-28', '2026-11-29', { status: 'blocked', origin: 'manual' }),        // bloqué dans l'outil
    R('2026-11-12', '2026-11-14', { status: 'cancelled' }), R('2026-11-15', '2026-11-16', { hidden: '1' })
  ];
  const j = x => JSON.parse(JSON.stringify(x));
  assert.deepEqual(j(ctx.closuresFor_(rows, 2)), [
    { start: '2026-11-05', end: '2026-11-06', kind: 'unbookable' },
    { start: '2026-11-10', end: '2026-11-11', kind: 'unbookable' },
    { start: '2026-11-25', end: '2026-11-29', kind: 'manual' }
  ]);
  // Durée minimale d'une nuit : le trou du 5 redevient réservable, la préparation compte comme fermée.
  assert.deepEqual(j(ctx.closuresFor_(rows, 1)), [
    { start: '2026-11-10', end: '2026-11-11', kind: 'manual' },
    { start: '2026-11-25', end: '2026-11-29', kind: 'manual' }
  ]);
  // Trou de 2 nuits entre un séjour et une fermeture, minimum 3 : non réservable.
  assert.deepEqual(j(ctx.closuresFor_([R('2026-12-01', '2026-12-03'), R('2026-12-05', '2026-12-20', { status: 'blocked', origin: 'ical' })], 3)), [
    { start: '2026-12-03', end: '2026-12-05', kind: 'unbookable' },
    { start: '2026-12-05', end: '2026-12-20', kind: 'manual' }
  ]);
  assert.deepEqual(j(ctx.closuresFor_([], 2)), []);
});

test('Gestionnaire : couleurs, jours fermés, heure, message WhatsApp ; aperçu propriétaire identique', () => {
  const { env, owner, manager, data } = setup();
  let m = env.api(manager, 'load');
  assert.match(m.nowTime, /^\d{2}:\d{2}$/);
  assert.equal(m.reservations.find(x => x.checkin === '2026-10-25').source, 'airbnb');
  assert.ok(m.closures.some(c => c.start === '2026-12-20' && c.kind === 'manual'), 'fermeture Booking du 20 déc.');
  assert.ok(m.closures.every(c => Object.keys(c).sort().join() === 'end,kind,start'), 'aucun détail sur la fermeture');
  assert.equal(m.settings.managerWaMessage, '', 'pas de message sans le téléphone');
  env.api(owner, 'saveSettings', Object.assign({}, data.settings, { managerShowPhone: true, managerLabel: 'Candy', arrivalGuide: 'Boîte à clés : code 1234', minNights: '3' }));
  m = env.api(manager, 'load');
  assert.match(m.settings.managerWaMessage, /\{gestionnaire\}/);
  assert.equal(m.settings.arrivalGuide, 'Boîte à clés : code 1234');
  assert.equal(m.settings.managerLabel, 'Candy');
  // Aperçu dans l'application du propriétaire : exactement les données de la gestionnaire, rien de plus.
  const p = env.api(owner, 'previewManager');
  assert.deepEqual(Object.keys(p).sort(), Object.keys(m).sort());
  assert.equal(JSON.stringify(p.reservations), JSON.stringify(m.reservations));
  assert.ok(!JSON.stringify(p).includes('412.3'), 'aucun montant dans l’aperçu');
  assert.throws(() => env.api(manager, 'previewManager'), /Action non autorisée/);
  const o = env.api(owner, 'load');
  assert.equal(o.settings.minNights, 3);
  assert.ok(Array.isArray(o.closures) && o.nowTime);
});

test('Gestionnaire : ses revenus, 50 € à chaque départ, mois par mois (perçu / à venir), jamais ceux du propriétaire', () => {
  const { env, owner, manager, data } = setup();
  // On est le 27 oct. 2026 : Jean part le 29 oct. ; Booking : départs 7 et 18 nov. ; Airbnb : départ 5 déc. Annulations exclues.
  let p = env.api(manager, 'load').pay;
  const j = x => JSON.parse(JSON.stringify(x));
  assert.equal(p.fee, 50);
  assert.deepEqual(j(p.months), [
    { ym: '2026-10', count: 1, paidCount: 0, amount: 50, paid: 0, toCome: 50 },
    { ym: '2026-11', count: 2, paidCount: 0, amount: 100, paid: 0, toCome: 100 },
    { ym: '2026-12', count: 1, paidCount: 0, amount: 50, paid: 0, toCome: 50 }
  ]);
  assert.ok(!JSON.stringify(p).includes('Jean'), 'que des montants, pas de liste');
  // Montant changé par le propriétaire ; vide = plus rien d'affiché ; montant absurde refusé.
  let d = env.api(owner, 'saveSettings', Object.assign({}, data.settings, { managerFee: '45,5' }));
  assert.equal(env.api(manager, 'load').pay.months.find(m => m.ym === '2026-11').amount, 91);
  d = env.api(owner, 'saveSettings', Object.assign({}, d.settings, { managerFee: '' }));
  assert.equal(d.settings.managerFee, 0);
  assert.equal(env.api(manager, 'load').pay, null);
  assert.throws(() => env.api(owner, 'saveSettings', Object.assign({}, d.settings, { managerFee: 'abc' })), /un montant par départ/);
  assert.throws(() => env.api(owner, 'saveSettings', Object.assign({}, d.settings, { managerFee: '5000' })), /un montant par départ/);
  // Départ du jour : perçu seulement après l'heure de départ (le ménage commence alors).
  const { ctx } = createEnv();
  const rows = [{ checkin: '2026-11-20', checkout: '2026-11-26', status: 'confirmed' }, { checkin: '2026-11-10', checkout: '2026-11-12', status: 'confirmed' },
    { checkin: '2026-11-27', checkout: '2026-11-30', status: 'confirmed' }, { checkin: '2026-11-01', checkout: '2026-11-03', status: 'cancelled' },
    { checkin: '2026-08-01', checkout: '2026-08-03', status: 'confirmed' }];
  const s = { managerFee: 50, checkoutTime: '10:00' };
  assert.deepEqual(j(ctx.managerPay_(rows, s, '2026-11-26', '09:30', '2026-10-27').months), [{ ym: '2026-11', count: 3, paidCount: 1, amount: 150, paid: 50, toCome: 100 }]);
  assert.deepEqual(j(ctx.managerPay_(rows, s, '2026-11-26', '10:30', '2026-10-27').months[0]), { ym: '2026-11', count: 3, paidCount: 2, amount: 150, paid: 100, toCome: 50 });
  assert.deepEqual(j(ctx.managerPay_([], s, '2026-11-26', '10:30', '2026-10-27').months), []);
});

test('Réglages : durée minimale et message WhatsApp contrôlés', () => {
  const { env, owner, data } = setup({ withIcal: false });
  const s = Object.assign({}, data.settings);
  for (const bad of ['0', '31', '2,5', 'abc', '']) {
    assert.throws(() => env.api(owner, 'saveSettings', Object.assign({}, s, { minNights: bad })), /Durée minimale de séjour/, bad);
  }
  let d = env.api(owner, 'saveSettings', Object.assign({}, s, { minNights: '4', managerWaMessage: '   ', arrivalGuide: ' Code 9 ' }));
  assert.equal(d.settings.minNights, 4);
  assert.match(d.settings.managerWaMessage, /^Bonjour \{prénom\}/, 'message vide → message par défaut');
  assert.equal(d.settings.arrivalGuide, 'Code 9');
  d = env.api(owner, 'saveSettings', Object.assign({}, d.settings, { managerWaMessage: 'Salut {prénom}' }));
  assert.equal(d.settings.managerWaMessage, 'Salut {prénom}');
});

test('Gestionnaire : réglages de confidentialité appliqués', () => {
  const { env, owner, manager, data } = setup();
  env.api(owner, 'saveSettings', Object.assign({}, data.settings, { managerShowGuestName: false, managerShowGuestCount: false }));
  const m = env.api(manager, 'load');
  assert.ok(m.reservations.every(r => r.guest === '' && r.guestsText === ''));
});

test('Gestionnaire : ses notes oui, celles du propriétaire non ; option désactivable', () => {
  const { env, owner, manager } = setup();
  let o = env.api(owner, 'saveNote', { date: '2026-10-29', text: 'Note proprio visible', visible: true });
  const ownerNote = o.notes[0];
  let m = env.api(manager, 'saveNote', { date: '2026-10-30', text: 'Plus de café' });
  const mine = m.notes.find(n => n.text === 'Plus de café');
  assert.equal(mine.author, 'manager');
  assert.throws(() => env.api(manager, 'deleteNote', { id: ownerNote.id }), /tes propres notes/);
  assert.throws(() => env.api(manager, 'saveNote', { id: ownerNote.id, date: '2026-10-29', text: 'hack' }), /tes propres notes/);
  o = env.api(owner, 'load');
  assert.ok(o.notes.some(n => n.text === 'Plus de café'), 'le propriétaire voit la note');
  m = env.api(manager, 'deleteNote', { id: mine.id });
  assert.ok(!m.notes.some(n => n.text === 'Plus de café'));
  env.api(owner, 'saveSettings', Object.assign({}, o.settings, { managerCanAddNotes: false }));
  assert.throws(() => env.api(manager, 'saveNote', { date: '2026-10-30', text: 'x' }), /désactivé/);
});

test('Changer le lien gestionnaire : l’ancien ne marche plus', () => {
  const { env, owner, manager } = setup({ withIcal: false });
  const d = env.api(owner, 'regenerateManagerLink');
  assert.throws(() => env.api(manager, 'load'), /Lien invalide/);
  env.api(d.managerUrl.split('k=')[1], 'load');
});

test('Fréquence de synchro : déclencheur recréé', () => {
  const { env, owner, data } = setup({ withIcal: false });
  env.api(owner, 'saveSettings', Object.assign({}, data.settings, { syncEveryHours: 6 }));
  const sync = () => env.triggers.filter(t => t.fn === 'syncAll');
  assert.equal(sync().length, 1);
  assert.equal(sync()[0].every, '6h');
  env.api(owner, 'saveSettings', Object.assign({}, data.settings, { syncEveryHours: 24 }));
  assert.equal(sync()[0].every, '1d');
  assert.equal(env.triggers.filter(t => t.fn === 'autoUpdate').length, 1, 'mise à jour auto conservée');
});

// ---------- Booking : factures mensuelles ----------
const fs = require('fs');
const INVOICE_LAYOUT = fs.readFileSync(__dirname + '/fixtures/booking-invoice-layout.txt', 'utf8');
const INVOICE_RAW = fs.readFileSync(__dirname + '/fixtures/booking-invoice-raw.txt', 'utf8');

test('Facture Booking réelle (2 mises en page) → période, ventes, commission, frais', () => {
  const { ctx } = createEnv();
  for (const txt of [INVOICE_LAYOUT, INVOICE_RAW]) {
    const inv = JSON.parse(JSON.stringify(ctx.parseBookingInvoice_(txt, 'Booking.com Invoice 9900000001')));
    assert.deepEqual(inv, { number: '9900000001', periodStart: '2026-07-01', periodEnd: '2026-07-31',
      sales: '2500', commission: '425', paymentFees: '37.5', total: '462.5' });
  }
  assert.equal(ctx.parseBookingInvoice_('rien à voir', ''), null);
});

function novInvoice() {
  return INVOICE_LAYOUT.replace('9900000001', '1670000001').replace('01/07/2026 - 31/07/2026', '01/11/2026 - 30/11/2026')
    .replace('EUR 2 500,00', 'EUR 1 000,00').replace('EUR 425,00', 'EUR 170,00').replace('EUR 37,50', 'EUR 15,00');
}

test('Booking : facture lue → net réel réparti, taux réel, mois futurs estimés', () => {
  const { env, owner } = setup();
  env.gmail.messages.push({ id: 'inv1', from: 'Booking.com <noreply@booking.com>', date: '2026-12-03T12:04:21Z',
    subject: 'Booking.com Invoice 1670000001', body: 'Nouvelle facture', attachment: novInvoice() });
  let d = env.api(owner, 'sync');
  assert.match(d.lastSync.message, /1 facture\(s\) Booking lue\(s\)/);
  assert.equal(env.drive.deleted, 1, 'fichier temporaire Drive supprimé');
  assert.equal(Object.keys(env.drive.files).length, 0);
  assert.equal(d.booking.invoices.length, 1);
  assert.equal(d.booking.invoices[0].net, 815);
  assert.equal(d.booking.ratePct, 18.5, '(170 + 15) / 1000');
  assert.equal(d.booking.rateSource, 'factures');
  const b1 = byKey(d, 'booking:7100000001'), b2 = byKey(d, 'booking:7100000003');
  assert.equal(b1.net, 407.5); assert.equal(b1.amountKind, 'facture');
  assert.equal(b2.net, 407.5);
  assert.equal(d.stats['2026'].months[10].revenue, 815);
  // Dates fermées sans e-mail : pas une réservation, aucun revenu estimé
  let ph = byKey(d, 'booking-ical:2026-12-20_2026-12-23');
  assert.equal(ph.status, 'blocked');
  assert.equal(ph.counted, false);
  assert.equal(byKey(d, 'booking-ical:2027-01-05_2027-10-22').counted, false, 'longue fermeture hors revenus');
  assert.equal(d.stats['2027'], undefined, 'aucune nuit comptée en 2027');
  // Le propriétaire indique que c'est une vraie réservation : décembre, pas encore facturé, est estimé
  d = env.api(owner, 'saveReservation', Object.assign({}, ph, { status: 'confirmed' }));
  ph = byKey(d, 'booking-ical:2026-12-20_2026-12-23');
  assert.equal(ph.amountKind, 'estimé');
  assert.equal(ph.net, 407.5);
  assert.equal(d.stats['2026'].months[11].estimated, 407.5);
  d = env.api(owner, 'sync');
  assert.equal(byKey(d, 'booking-ical:2026-12-20_2026-12-23').status, 'confirmed', 'choix conservé à la synchro');
  assert.deepEqual(d.reservations.filter(r => r.missingAmount).map(r => r.key), ['airbnb:HMTEST0004'], 'Booking : plus rien à saisir');
  // Montant saisi à la main sur une réservation : le reste de la facture va à l'autre
  d = env.api(owner, 'saveReservation', Object.assign({}, b1, { amountNet: '500' }));
  assert.equal(byKey(d, 'booking:7100000003').net, 315);
  assert.equal(d.stats['2026'].months[10].revenue, 815);
  // Prix client saisi : converti avec le taux réel des factures
  d = env.api(owner, 'saveReservation', Object.assign({}, byKey(d, 'booking:7100000001'), { amountNet: '', amountGross: '600' }));
  assert.equal(byKey(d, 'booking:7100000001').net, 489, '600 × (1 − 18,5 %)');
  // Facture déjà lue : pas relue, pas de doublon
  d = env.api(owner, 'sync');
  assert.equal(d.booking.invoices.length, 1);
  assert.equal(env.drive.n, 1);
});

test('Booking : facture sans réservation identifiée → revenu quand même compté', () => {
  const { env, owner } = setup();
  env.gmail.messages.push({ id: 'inv7', from: 'noreply@booking.com', date: '2026-08-03T08:49:15Z',
    subject: 'Booking.com Invoice 9900000001', body: '', attachment: INVOICE_LAYOUT });
  const d = env.api(owner, 'sync');
  assert.equal(d.stats['2026'].months[6].revenue, 2037.5, '2500 − 425 − 37,5');
  assert.equal(d.stats['2026'].total.bySource.booking >= 2037.5, true);
});

test('Booking : conversion PDF en échec → avertissement, nouvel essai ensuite', () => {
  const { env, owner } = setup();
  env.gmail.messages.push({ id: 'inv1', from: 'noreply@booking.com', date: '2026-12-03T12:04:21Z',
    subject: 'Booking.com Invoice 1670000001', body: '', attachment: novInvoice() });
  env.drive.fail = true;
  let d = env.api(owner, 'sync');
  assert.match(d.lastSync.message, /non lue .*nouvel essai/);
  assert.equal(d.booking.invoices.length, 0);
  env.drive.fail = false;
  d = env.api(owner, 'sync');
  assert.equal(d.booking.invoices.length, 1);
});

test('Commission Booking : vide = taux des factures, sinon réglage', () => {
  const { env, owner, data } = setup();
  assert.equal(data.booking.ratePct, 17);
  assert.equal(data.booking.rateSource, 'défaut');
  const d = env.api(owner, 'saveSettings', Object.assign({}, data.settings, { bookingCommissionPct: '15,5' }));
  assert.equal(d.booking.ratePct, 15.5);
  assert.equal(d.booking.rateSource, 'réglage');
});

test('Gestionnaire : aucune donnée de facture', () => {
  const { env, owner, manager } = setup();
  env.gmail.messages.push({ id: 'inv1', from: 'noreply@booking.com', date: '2026-12-03T12:04:21Z',
    subject: 'Booking.com Invoice 1670000001', body: '', attachment: novInvoice() });
  env.api(owner, 'sync');
  const raw = JSON.stringify(env.api(manager, 'load'));
  for (const f of ['1670000001', '"net"', '407.5', 'invoices', 'ratePct']) assert.ok(!raw.includes(f), f);
});

test('Boîte très chargée : lecture étalée sur plusieurs synchros, rien de perdu', () => {
  const { env, owner } = setup({ noSync: true, withIcal: false });
  for (let i = 0; i < 900; i++) env.gmail.messages.unshift({ id: 'p' + i, from: 'automated@airbnb.com', date: '2026-01-01T10:00:00Z', subject: 'Promo ' + i, body: '' });
  let d = env.api(owner, 'sync');
  assert.match(d.lastSync.message, /suite à la prochaine synchro/);
  let n = 1;
  while (/suite à la prochaine synchro/.test(d.lastSync.message) && n < 10) { d = env.api(owner, 'sync'); n++; }
  assert.equal(n, 4, '900 e-mails lus en 4 passages de 300 maximum');
  assert.ok(byKey(d, 'airbnb:HMTEST0001'), 'confirmation lue');
  assert.equal(byKey(d, 'airbnb:HMTEST0003').status, 'cancelled');
});

// ---------- calendrier toujours à jour même si un e-mail manque ----------
test('Booking : annulation sans e-mail → retirée du planning, revient si les dates réapparaissent', () => {
  const { env, owner, manager } = setup();
  const ics = bookingIcs().replace(/BEGIN:VEVENT\r\nDTSTAMP:20261027T080000Z\r\nDTSTART;VALUE=DATE:20261115[\s\S]*?END:VEVENT\r\n/, '');
  env.fetchMap[BOOKING_URL] = { body: ics };
  let d = env.api(owner, 'sync');
  const r = byKey(d, 'booking:7100000003');
  assert.equal(r.status, 'cancelled');
  assert.equal(r.autoStatus, 'absent');
  assert.match(d.lastSync.message, /absente du calendrier : considérée annulée/);
  assert.ok(!env.api(manager, 'load').reservations.some(x => x.checkin === '2026-11-15'), 'disparue du planning gestionnaire');
  env.fetchMap[BOOKING_URL] = { body: bookingIcs() };
  d = env.api(owner, 'sync');
  assert.equal(byKey(d, 'booking:7100000003').status, 'confirmed');
});

test('Booking : dates changées sans e-mail → réservation déplacée, pas de doublon', () => {
  const { env, owner } = setup();
  env.fetchMap[BOOKING_URL] = { body: bookingIcs().replace('DTSTART;VALUE=DATE:20261104', 'DTSTART;VALUE=DATE:20261110').replace('DTEND;VALUE=DATE:20261107', 'DTEND;VALUE=DATE:20261113') };
  const d = env.api(owner, 'sync');
  const r = byKey(d, 'booking:7100000001');
  assert.equal(r.checkin, '2026-11-10');
  assert.equal(r.checkout, '2026-11-13');
  assert.equal(r.status, 'confirmed');
  assert.ok(!byKey(d, 'booking-ical:2026-11-10_2026-11-13'), 'pas de réservation fantôme');
  assert.deepEqual(d.overlaps, []);
  assert.match(d.lastSync.message, /dates changées/);
});

test('Airbnb : annulation sans e-mail → retirée ; e-mail d’annulation tardif sans effet de bord', () => {
  const { env, owner } = setup();
  env.gmail.messages.push({ id: 'a9', from: 'automated@airbnb.com', date: new Date().toISOString(),
    subject: 'Réservation confirmée : Léa Petit arrive le 10 déc.',
    body: airbnbConfirmation({ first: 'Léa', last: 'Petit', code: 'HMTEST0009', arrLine: '10 DÉC.', datesLine: 'jeu. 10 déc. sam. 12 déc.', guests: '2 adultes', earn: '200,00', total: '250,00' }) });
  const ev = ['BEGIN:VEVENT', 'DTEND;VALUE=DATE:20261212', 'DTSTART;VALUE=DATE:20261210', 'UID:x9@airbnb.com',
    'DESCRIPTION:Reservation URL: https://www.airbnb.com/hosting/reservations/details/HMTEST0009', 'SUMMARY:Reserved', 'END:VEVENT'];
  env.fetchMap[AIRBNB_URL] = { body: airbnbIcs(ev) };
  let d = env.api(owner, 'sync');
  assert.equal(byKey(d, 'airbnb:HMTEST0009').status, 'confirmed');
  env.fetchMap[AIRBNB_URL] = { body: airbnbIcs() };
  d = env.api(owner, 'sync');
  assert.equal(byKey(d, 'airbnb:HMTEST0009').status, 'cancelled');
  env.gmail.messages.push({ id: 'a10', from: 'automated@airbnb.com', date: new Date().toISOString(), subject: 'Annulation de la réservation HMTEST0009 (10–12 déc. 2026)', body: '' });
  d = env.api(owner, 'sync');
  const r = byKey(d, 'airbnb:HMTEST0009');
  assert.equal(r.status, 'cancelled');
  assert.equal(d.reservations.filter(x => x.code === 'HMTEST0009').length, 1);
});

test('Nouvelle réservation : e-mail reçu avant la mise à jour du calendrier → pas annulée par erreur', () => {
  const { env, owner } = setup();
  env.gmail.messages.push({ id: 'b20', from: 'noreply@booking.com', date: new Date().toISOString(),
    subject: 'Booking.com - Nouvelle réservation ! (7100000020, samedi 9 janvier 2027)', body: '' });
  let d = env.api(owner, 'sync');
  assert.equal(byKey(d, 'booking:7100000020').status, 'confirmed');
  d = env.api(owner, 'sync');
  assert.equal(byKey(d, 'booking:7100000020').status, 'confirmed', 'jamais vue dans le calendrier et connue depuis moins de 48 h');
});

test('Calendrier vide suspect : rien n’est annulé', () => {
  const { env, owner } = setup();
  env.fetchMap[BOOKING_URL] = { body: 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR' };
  const d = env.api(owner, 'sync');
  assert.equal(byKey(d, 'booking:7100000001').status, 'confirmed');
  assert.match(d.lastSync.message, /vide alors que/);
});

test('Annulation par e-mail Booking puis nouvelle réservation aux mêmes dates', () => {
  const { env, owner } = setup();
  env.gmail.messages.push({ id: 'b30', from: 'noreply@booking.com', date: new Date().toISOString(),
    subject: 'Booking.com - Réservation annulée ! (7100000001, mercredi 4 novembre 2026)', body: '' });
  env.gmail.messages.push({ id: 'b31', from: 'noreply@booking.com', date: new Date(Date.now() + 1000).toISOString(),
    subject: 'Booking.com - Nouvelle réservation ! (7100000031, mercredi 4 novembre 2026)', body: '' });
  const d = env.api(owner, 'sync');
  assert.equal(byKey(d, 'booking:7100000001').status, 'cancelled');
  const n = byKey(d, 'booking:7100000031');
  assert.equal(n.status, 'confirmed');
  assert.equal(n.checkout, '2026-11-07');
  assert.deepEqual(d.overlaps, []);
});

test('Application installable : adresse réglable, vide = liens directs', () => {
  const { env, owner, data } = setup({ withIcal: false });
  assert.ok(data.managerUrl.startsWith('https://rnab26.github.io/Gestion-Airbnb-Booking/#https://script.google.com/'));
  let d = env.api(owner, 'saveSettings', Object.assign({}, data.settings, { appUrl: '' }));
  assert.equal(d.managerUrl, d.managerDirectUrl);
  assert.throws(() => env.api(owner, 'saveSettings', Object.assign({}, data.settings, { appUrl: 'http://x' })), /Adresse de l'application/);
  d = env.api(owner, 'saveSettings', Object.assign({}, data.settings, { appUrl: 'https://exemple.fr/app/' }));
  assert.ok(d.ownerUrl.startsWith('https://exemple.fr/app/#'));
});

test('Limite Gmail atteinte : pas d’erreur rouge, lecture reprise ensuite sans perte', () => {
  const { env, owner } = setup({ noSync: true });
  env.gmail.quotaAfter = 4; // Gmail refuse à partir de la 5e lecture (même après les nouveaux essais)
  let d = env.api(owner, 'sync');
  assert.equal(d.lastSync.ok, true, d.lastSync.message);
  assert.match(d.lastSync.message, /limite Gmail|limite les lectures/);
  assert.ok(!/Quota exceeded/.test(d.lastSync.message), 'message technique masqué');
  env.gmail.quotaAfter = undefined;
  d = env.api(owner, 'sync');
  d = env.api(owner, 'sync');
  assert.equal(byKey(d, 'airbnb:HMTEST0001').net, 412.3);
  assert.equal(byKey(d, 'airbnb:HMTEST0003').status, 'cancelled');
  assert.equal(byKey(d, 'booking:7100000002').status, 'cancelled');
  assert.ok(env.gmail.slept > 0, 'appels Gmail espacés');
});

test('Booking : séjours qui se suivent fusionnés en une seule plage iCal → aucun annulé, départs déduits (bug réel du 30 nov. 2026)', () => {
  const { env, owner, manager } = setup();
  const ics = (events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//admin.booking.com//EN', 'CALSCALE:GREGORIAN']
    .concat(...events.map(([s, e], i) => ['BEGIN:VEVENT', 'DTSTAMP:20261027T080000Z', 'DTSTART;VALUE=DATE:' + s, 'DTEND;VALUE=DATE:' + e, 'UID:m' + i + '@booking.com', 'SUMMARY:CLOSED - Not available', 'END:VEVENT']))
    .concat(['END:VCALENDAR']).join('\r\n');
  // Nouvelle réservation qui arrive le jour du départ de 7100000001 (4 → 7 nov.).
  env.gmail.messages.push({ id: 'b9', from: 'Booking.com <noreply@booking.com>', date: '2026-10-26T09:00:00Z',
    subject: 'Booking.com - Nouvelle réservation ! (7100000009, samedi 7 novembre 2026)', body: 'Booking confirmation — 7100000009' });
  env.fetchMap[BOOKING_URL] = { body: ics([['20261104', '20261107'], ['20261107', '20261110'], ['20261115', '20261118']]) };
  let d = env.api(owner, 'sync');
  assert.equal(byKey(d, 'booking:7100000009').checkout, '2026-11-10');
  // Booking fusionne ensuite les deux séjours en une plage 4 → 10 nov. (comme dans le vrai export).
  env.fetchMap[BOOKING_URL] = { body: ics([['20261104', '20261110'], ['20261115', '20261118']]) };
  d = env.api(owner, 'sync');
  const a = byKey(d, 'booking:7100000001'), b = byKey(d, 'booking:7100000009');
  assert.equal(a.status, 'confirmed');
  assert.equal(b.status, 'confirmed', 'pas prise pour annulée');
  assert.equal(a.checkout, '2026-11-07', 'départ = arrivée suivante dans la plage');
  assert.equal(b.checkout, '2026-11-10', 'départ = fin de la plage');
  assert.ok(!/absente du calendrier/.test(d.lastSync.message), d.lastSync.message);
  assert.ok(env.api(manager, 'load').reservations.some(r => r.checkin === '2026-11-07'), 'visible chez la gestionnaire');
  // Une réservation déjà marquée annulée à tort revient d'elle-même.
  const rows = env.sheet('Reservations').data;
  const H = rows[0], k = H.indexOf('key'), st = H.indexOf('status'), au = H.indexOf('autoStatus');
  const row = rows.find(r => r[k] === 'booking:7100000009');
  row[st] = 'cancelled'; row[au] = 'absent';
  d = env.api(owner, 'sync');
  assert.equal(byKey(d, 'booking:7100000009').status, 'confirmed', 'rétablie');
  // Séjour en cours : la plage commence « aujourd'hui », pas à l'arrivée → toujours vu.
  env.fetchMap[BOOKING_URL] = { body: ics([['20261105', '20261110'], ['20261115', '20261118']]) };
  d = env.api(owner, 'sync');
  assert.equal(byKey(d, 'booking:7100000001').status, 'confirmed');
});

test('Booking : dates fermées (vrai export) jamais comptées comme réservation ni montrées à la gestionnaire', () => {
  const { env, manager, data } = setup();
  const blk = byKey(data, 'booking-ical:2027-01-05_2027-10-22');
  assert.equal(blk.status, 'blocked');
  assert.equal(blk.missingAmount, false);
  assert.deepEqual(data.overlaps, []);
  const m = env.api(manager, 'load');
  assert.ok(!m.reservations.some(r => r.checkin === '2027-01-05' || r.checkin === '2026-12-20'));
});

test('Fichier tout-en-un (dist/) : à jour et fonctionne sans Index.html', () => {
  const p = require('path');
  const built = fs.readFileSync(p.join(__dirname, '..', 'dist', 'Code-complet.gs'), 'utf8');
  const src = fs.readFileSync(p.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');
  const html = fs.readFileSync(p.join(__dirname, '..', 'apps-script', 'Index.html'), 'utf8');
  assert.ok(built.includes(src) && built.includes(JSON.stringify(html)), 'lance node tools/build.js');
  const env = createEnv({ codeFile: p.join(__dirname, '..', 'dist', 'Code-complet.gs') });
  env.ctx.HtmlService.createTemplateFromFile = () => { throw new Error('Index.html ne doit pas être utilisé'); };
  const res = env.install();
  const page = env.ctx.doGet({ parameter: { k: res.directUrl.split('k=')[1] } }).getContent();
  assert.ok(page.includes('"mode":"owner"') && page.includes('function renderOwner'));
});

// ---------- mise à jour automatique ----------
function updateEnv(remoteVersion) {
  const s = setup({ withIcal: false });
  const p = require('path');
  const bundle = fs.readFileSync(p.join(__dirname, '..', 'dist', 'Code-complet.gs'), 'utf8');
  s.env.update.github['dist/Code-complet.gs'] = bundle.replace(/var APP_VERSION = '[^']+'/, "var APP_VERSION = '" + remoteVersion + "'");
  s.env.update.github['apps-script/appsscript.json'] = s.env.update.currentManifest;
  return s;
}

test('Mise à jour auto : nouvelle version → code remplacé, version créée, déploiement basculé', () => {
  const { env, owner } = updateEnv('9.9.9');
  const d = env.api(owner, 'checkUpdate');
  assert.equal(d.lastUpdate.ok, true, d.lastUpdate.message);
  assert.match(d.lastUpdate.message, /→ 9\.9\.9/);
  const calls = env.update.calls.map(c => c.method + ' ' + c.path);
  assert.deepEqual(calls, ['get /projects/SCRIPT_ID/content', 'put /projects/SCRIPT_ID/content', 'post /projects/SCRIPT_ID/versions', 'put /projects/SCRIPT_ID/deployments/TEST']);
  const files = env.update.calls[1].body.files;
  assert.deepEqual(files.map(f => f.name + ':' + f.type), ['Code:SERVER_JS', 'appsscript:JSON']);
  assert.match(files[0].source, /var APP_VERSION = '9\.9\.9'/);
  assert.equal(env.update.calls[3].body.deploymentConfig.versionNumber, 7);
});

test('Mise à jour auto : déjà à jour → rien touché', () => {
  const { env, owner, data } = updateEnv('X');
  env.update.github['dist/Code-complet.gs'] = env.update.github['dist/Code-complet.gs'].replace("var APP_VERSION = 'X'", "var APP_VERSION = '" + data.version + "'");
  const d = env.api(owner, 'checkUpdate');
  assert.match(d.lastUpdate.message, /Déjà à jour.*prêtes/);
  assert.deepEqual(env.update.calls.map(c => c.method), ['get'], 'seulement la vérification du droit de mise à jour');
  env.update.noScope = true;
  assert.throws(() => env.api(owner, 'checkUpdate'), /touche « Autoriser »/, 'droit manquant signalé même à jour');
});

test('Mise à jour auto : nouveaux accès Google demandés → pas installée, propriétaire prévenu', () => {
  const { env, owner } = updateEnv('9.9.9');
  const m = JSON.parse(env.update.currentManifest);
  m.oauthScopes.push('https://mail.google.com/');
  env.update.github['apps-script/appsscript.json'] = JSON.stringify(m);
  assert.throws(() => env.api(owner, 'checkUpdate'), /nouveaux accès Google/);
  assert.ok(!env.update.calls.some(c => c.method === 'put'));
  assert.equal(env.api(owner, 'load').lastUpdate.needsOwner, true);
});

test('Mise à jour auto : code tronqué refusé ; API non activée → message clair', () => {
  let { env, owner } = updateEnv('9.9.9');
  env.update.github['dist/Code-complet.gs'] = env.update.github['dist/Code-complet.gs'].slice(0, 50000) + "\nvar INDEX_HTML_ = 'x';";
  assert.throws(() => env.api(owner, 'checkUpdate'), /invalide|incomplet/);
  assert.ok(!env.update.calls.some(c => c.method === 'put'));
  ({ env, owner } = updateEnv('9.9.9'));
  env.update.apiDisabled = true;
  assert.throws(() => env.api(owner, 'checkUpdate'), /script\.google\.com\/home\/usersettings/);
});

test('Mise à jour auto : déclencheur quotidien posé, désactivable, réservé au propriétaire', () => {
  const { env, owner, manager, data } = updateEnv('9.9.9');
  assert.ok(env.triggers.some(t => t.fn === 'autoUpdate' && t.every === '1d' && t.atHour === 4));
  assert.throws(() => env.api(manager, 'checkUpdate'), /Action non autorisée/);
  env.api(owner, 'saveSettings', Object.assign({}, data.settings, { autoUpdateEnabled: false }));
  env.ctx.autoUpdate();
  assert.equal(env.update.calls.length, 0, 'désactivée : rien');
  env.api(owner, 'saveSettings', Object.assign({}, data.settings, { autoUpdateEnabled: true }));
  env.ctx.autoUpdate();
  assert.ok(env.update.calls.some(c => /deployments/.test(c.path)));
});

test('Corps d’e-mail en octets (service avancé réel) ou en base64 sans remplissage : lus tous les deux', () => {
  for (const b64 of [false, true]) {
    const { env, owner } = setup({ noSync: true, withIcal: false });
    env.gmail.base64Bodies = b64;
    const d = env.api(owner, 'sync');
    assert.ok(!/décoder/.test(d.lastSync.message), d.lastSync.message);
    assert.equal(byKey(d, 'airbnb:HMTEST0001').net, 412.3, b64 ? 'base64' : 'octets');
  }
});

test('E-mail en erreur : pas marqué comme lu, relu à la synchro suivante', () => {
  const { env, owner } = setup({ noSync: true, withIcal: false });
  const realGet = env.ctx.Gmail.Users.Messages.get;
  let fail = true;
  env.ctx.Gmail.Users.Messages.get = function (u, id, o) {
    if (fail && id === 'a1' && o.format === 'full') throw new Error('Impossible de décoder la chaîne.');
    return realGet.apply(this, arguments);
  };
  let d = env.api(owner, 'sync');
  assert.ok(!byKey(d, 'airbnb:HMTEST0001'));
  fail = false;
  d = env.api(owner, 'sync');
  assert.equal(byKey(d, 'airbnb:HMTEST0001').net, 412.3);
});

test('Mise à niveau : e-mails marqués lus par une ancienne version relus une fois', () => {
  const { env, owner } = setup({ noSync: true, withIcal: false });
  env.ctx.writeRows_('_emails_lus', ['id'], env.gmail.messages.map(m => ({ id: m.id })));
  let d = env.api(owner, 'sync');
  assert.equal(byKey(d, 'airbnb:HMTEST0001').net, 412.3, 'relu malgré l’ancienne liste');
  d = env.api(owner, 'sync');
  assert.match(d.lastSync.message, /0 e-mail\(s\) lu\(s\)/, 'pas de relecture à chaque fois');
});

test('Airbnb : provenance du voyageur et 4 derniers chiffres du téléphone', () => {
  const { ctx } = createEnv();
  const body = messages[0].body.replace('Identité vérifiée · 2 commentaires\n\nBonjour', 'Identité vérifiée · 2 commentaires\n\nLyon, France\n\nBonjour');
  assert.equal(ctx.parseAirbnbConfirmation_(messages[0].subject, body, '2026-09-09').location, 'Lyon, France');
  assert.equal(ctx.parseAirbnbConfirmation_(messages[0].subject, messages[0].body, '2026-09-09').location, '', 'message du voyageur ignoré');
  const msg2 = messages[0].body.replace('Identité vérifiée · 2 commentaires\n\nBonjour', 'Identité vérifiée · 2 commentaires\n\nBonjour, à bientôt');
  assert.equal(ctx.parseAirbnbConfirmation_(messages[0].subject, msg2, '2026-09-09').location, '');
  const { data } = setup();
  assert.equal(byKey(data, 'airbnb:HMTEST0004').phone, '…9876', 'iCal Airbnb');
});

test('Dates bloquées Airbnb en gris ; blocage en double d’une réservation supprimé ; téléphone modifiable', () => {
  const { env, owner, manager, data } = setup();
  const blk = byKey(data, 'airbnb-block:2026-11-25_2026-11-27');
  assert.equal(blk.status, 'blocked');
  assert.equal(blk.counted, false);
  env.fetchMap[AIRBNB_URL] = { body: airbnbIcs(['BEGIN:VEVENT', 'DTEND;VALUE=DATE:20261107', 'DTSTART;VALUE=DATE:20261104', 'UID:imp@airbnb.com', 'SUMMARY:Airbnb (Not available)', 'END:VEVENT']) };
  let d = env.api(owner, 'sync');
  assert.ok(!byKey(d, 'airbnb-block:2026-11-04_2026-11-07'), 'réservation Booking importée dans Airbnb : pas de doublon gris');
  const r = byKey(d, 'booking:7100000001');
  d = env.api(owner, 'saveReservation', Object.assign({}, r, { phone: '+33 6 12 34 56 78', location: 'Madrid, Espagne', guest: 'Ana Lopez' }));
  const r2 = byKey(d, 'booking:7100000001');
  assert.equal(r2.phone, '+33 6 12 34 56 78');
  assert.equal(r2.location, 'Madrid, Espagne');
  d = env.api(owner, 'sync');
  assert.equal(byKey(d, 'booking:7100000001').phone, '+33 6 12 34 56 78', 'gardé à la synchro');
  let m = env.api(manager, 'load');
  assert.ok(!JSON.stringify(m).includes('12 34 56'), 'téléphone masqué à la gestionnaire par défaut');
  env.api(owner, 'saveSettings', Object.assign({}, d.settings, { managerShowPhone: true }));
  m = env.api(manager, 'load');
  assert.equal(m.reservations.find(x => x.checkin === '2026-11-04').phone, '+33 6 12 34 56 78');
});

test('Autorisation manquante pour la mise à jour : lien « Autoriser » proposé, message clair', () => {
  const { env, owner } = updateEnv('9.9.9');
  assert.equal(env.api(owner, 'load').authUrl, '');
  env.update.authRequired = true;
  env.update.noScope = true;
  assert.throws(() => env.api(owner, 'checkUpdate'), /touche « Autoriser »/);
  const d = env.api(owner, 'load');
  assert.equal(d.authUrl, 'https://script.google.com/macros/d/SCRIPT_ID/authorize');
  assert.equal(d.lastUpdate.needsAuth, true);
});

test('Booking sans départ connu : montant estimé à la moyenne par séjour, nuits signalées', () => {
  const { env, owner } = setup();
  env.gmail.messages.push({ id: 'inv1', from: 'noreply@booking.com', date: '2026-12-03T12:04:21Z', subject: 'Booking.com Invoice 1670000001', body: '',
    attachment: INVOICE_LAYOUT.replace('01/07/2026 - 31/07/2026', '01/11/2026 - 30/11/2026').replace('EUR 2 500,00', 'EUR 1 000,00').replace('EUR 425,00', 'EUR 170,00').replace('EUR 37,50', 'EUR 15,00') });
  env.gmail.messages.push({ id: 'b40', from: 'noreply@booking.com', date: '2026-12-10T10:00:00Z', subject: 'Booking.com - Nouvelle réservation ! (7100000040, lundi 4 janvier 2027)', body: '' });
  const d = env.api(owner, 'sync');
  const r = byKey(d, 'booking:7100000040');
  assert.equal(r.checkout, '');
  assert.equal(r.amountKind, 'estimé');
  assert.equal(r.net, 407.5, '815 € / 2 séjours facturés');
  assert.equal(d.stats['2027'].total.staysWithoutNights, 1);
});

test('Mise à jour via l’accès clasp rangé dans les propriétés (API désactivée sur le projet par défaut)', () => {
  const { env, owner, manager } = updateEnv('9.9.9');
  env.update.projectApiOff = true;
  assert.throws(() => env.api(owner, 'checkUpdate'), /pas encore activées/);
  assert.throws(() => env.api(owner, 'setUpdaterCreds', { client_id: 'x', client_secret: 'y', refresh_token: 'z' }), /invalide/);
  assert.throws(() => env.api(manager, 'setUpdaterCreds', {}), /Action non autorisée/);
  let d = env.api(owner, 'setUpdaterCreds', { client_id: '123-abc.apps.googleusercontent.com', client_secret: 'GOCSPX-test', refresh_token: '1//0abc-DEF_ghi' });
  assert.equal(d.updaterReady, true);
  assert.ok(!JSON.stringify(d).includes('1//0abc'), 'le jeton ne revient jamais à l’écran');
  env.update.calls = [];
  d = env.api(owner, 'checkUpdate');
  assert.match(d.lastUpdate.message, /→ 9\.9\.9/);
  assert.ok(env.update.calls.every(c => c.auth === 'Bearer CLASP_TOKEN'));
  env.update.tokenRevoked = true;
  assert.throws(() => env.api(owner, 'checkUpdate'), /retiré du compte/);
  d = env.api(owner, 'clearUpdaterCreds');
  assert.equal(d.updaterReady, false);
});

test('Booking : message du client → nom, arrivée et départ (séjour passé hors calendrier)', () => {
  const { ctx } = createEnv();
  const { GUEST_MSG } = require('./fixtures/emails');
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.parseBookingGuestMessage_(GUEST_MSG))),
    { number: '7100000001', guest: 'ANA LOPEZ', checkin: '2026-11-04', checkout: '2026-11-07' });
  const { env, owner } = setup({ noSync: true, withIcal: false });
  env.gmail.messages.push({ id: 'g1', from: '7100000099-abcd@guest.booking.com', date: '2026-05-01T10:00:00Z',
    subject: 'WANDAS KRZYSZTOF nous a envoyé ce message',
    body: GUEST_MSG.replace(/7100000001/g, '7100000099').replace(/ANA LOPEZ/g, 'WANDAS KRZYSZTOF').replace('mercredi 4 novembre 2026', 'mercredi 6 mai 2026').replace('samedi 7 novembre 2026', 'samedi 9 mai 2026') });
  const d = env.api(owner, 'sync');
  const r = byKey(d, 'booking:7100000099');
  assert.equal(r.guest, 'WANDAS KRZYSZTOF');
  assert.equal(r.checkin, '2026-05-06');
  assert.equal(r.checkout, '2026-05-09');
  assert.equal(r.nights, 3);
});

// Cas réel du 21 nov. 2026 : Booking exporte la réservation du 29 déc. et les dates fermées qui suivent
// (jusqu'à la fin de son calendrier) en UNE plage de 322 nuits → prise pour un séjour à ≈ 41 654 €.
test('Booking : plage iCal séjour + fermeture (322 nuits) → départ inconnu, pas de montant géant', () => {
  const { env, owner } = setup();
  env.gmail.messages.push({ id: 'b40', from: 'noreply@booking.com', date: new Date().toISOString(),
    subject: 'Booking.com - Nouvelle réservation ! (7400000001, mardi 29 décembre 2026)', body: '' });
  const longEv = ['BEGIN:VEVENT', 'DTSTAMP:20261027T080000Z', 'DTSTART;VALUE=DATE:20261229', 'DTEND;VALUE=DATE:20271116',
    'UID:b40@booking.com', 'SUMMARY:CLOSED - Not available', 'END:VEVENT'].join('\r\n');
  env.fetchMap[BOOKING_URL] = { body: bookingIcs().replace('END:VCALENDAR', longEv + '\r\nEND:VCALENDAR') };
  let d = env.api(owner, 'sync');
  let r = byKey(d, 'booking:7400000001');
  assert.equal(r.checkout, '', 'départ inconnu, pas le 16 nov. 2027');
  assert.ok(!(r.net > 2000), 'pas de montant géant : ' + r.net);
  const blk = d.reservations.find(x => x.status === 'blocked' && x.checkin === '2026-12-29' && x.checkout === '2027-11-16');
  assert.ok(blk, 'le reste de la plage est affiché bloqué');
  // Une donnée déjà faussée par l'ancienne version est réparée à la synchro suivante.
  const sh = env.sheet('Reservations'); const h = sh.data[0];
  const i = sh.data.findIndex(x => x[h.indexOf('key')] === 'booking:7400000001');
  sh.data[i][h.indexOf('checkout')] = '2027-11-16';
  d = env.api(owner, 'sync');
  r = byKey(d, 'booking:7400000001');
  assert.equal(r.checkout, '', 'ancien départ aberrant effacé');
  assert.ok(!d.reservations.some(x => x.status !== 'blocked' && x.nights > 45), 'aucun séjour de plus de 45 nuits');
});

// ---------- import de l'export des réservations Booking (1.5.0) ----------
const bx = require('./fixtures/booking-export');
function importFile(env, owner, buf, name) {
  return env.api(owner, 'importBookingExport', { name: name || 'releve.xls', data: bx.b64(buf) });
}
function withInvoice(env) {
  env.ctx.writeRows_('FacturesBooking', env.ctx.INVOICE_COLS, [bx.OCTOBER_INVOICE]);
}

test('Export Booking : relevé .xls (structure réelle), .xlsx et CSV lus pareil, colonnes reconnues', () => {
  const { ctx } = createEnv();
  const fromXls = ctx.parseBookingExport_(ctx.readTableFile_(bx.b64(bx.xls())));
  const fromXlsSplit = ctx.parseBookingExport_(ctx.readTableFile_(bx.b64(bx.xls(null, { sstMax: 41 }))));
  const fromCsv = ctx.parseBookingExport_(ctx.readTableFile_(bx.b64('﻿' + bx.csv())));
  const fromXlsx = ctx.parseBookingExport_(ctx.readTableFile_(bx.b64(bx.xlsx())));
  const j = x => JSON.parse(JSON.stringify(x));
  assert.deepEqual(j(fromXls.errors), []);
  assert.equal(fromXls.records.length, 8);
  assert.deepEqual(j(fromXlsSplit.records), j(fromXls.records), 'textes coupés entre SST et CONTINUE');
  assert.deepEqual(j(fromCsv.records), j(fromXls.records));
  assert.deepEqual(j(fromXlsx.records), j(fromXls.records));
  const raw = ctx.readTableFile_(bx.b64(bx.xls()));
  assert.equal(raw[0].length, 26);
  assert.equal(raw[0][3], 'Arrivée&nbsp;');
  assert.equal(raw[1][0], '7100000103', 'numéro (nombre Excel) lu sans décimales');
  const r = fromXls.records.find(x => x.number === '7100000101');
  assert.deepEqual(j(r), { line: 3, number: '7100000101', guest: 'Claire Martin', checkin: '2026-10-01', checkout: '2026-10-04', cancelled: false,
    price: 400, commission: 68, commissionPct: 17, people: '3', guestsText: '2 adultes, 1 enfant', country: 'France', phone: '' });
  assert.equal(fromXls.records.find(x => x.number === '7100000102').commission, 110.5595, 'commission à 4 décimales, sans arrondi');
  assert.equal(fromXls.records.find(x => x.number === '7100000104').cancelled, true);
  // Variante anglaise, séparateur « , », dates jj/mm/aaaa, « Réservé par » seul, téléphone présent.
  const en = [['Book number', 'Booked by', 'Check-in', 'Check-out', 'Status', 'Persons', 'Price', 'Commission amount', 'Booker country', 'Phone number'],
    ['7100000201', 'Smith, John', '05/10/2026', '08/10/2026', 'ok', '2', '310.50 EUR', '46.58 EUR', 'gb', '+44 7700 900000']];
  const p = ctx.parseBookingExport_(ctx.readTableFile_(bx.b64(bx.csv(en, ','))));
  assert.equal(p.records[0].guest, 'John Smith');
  assert.equal(p.records[0].checkin, '2026-10-05');
  assert.equal(p.records[0].price, 310.5);
  assert.equal(p.records[0].country, 'Royaume-Uni');
  assert.equal(p.records[0].phone, '+44 7700 900000');
  // Relevé « avec coordonnées clients » réel (1er déc. 2026) : chiffres seuls, indicatif compris,
  // sauf des numéros français sans le 0 (9 chiffres). Numéros fictifs de même forme.
  assert.equal(ctx.exportPhone_('34600000001', 'es'), '+34600000001');
  assert.equal(ctx.exportPhone_('33612345678', 'fr'), '+33612345678');
  assert.equal(ctx.exportPhone_('612345678', 'fr'), '+33612345678', 'français sans le 0');
  assert.equal(ctx.exportPhone_('06 12 34 56 78', 'fr'), '+33612345678');
  assert.equal(ctx.exportPhone_('5511900000000', 'br'), '+5511900000000');
  assert.equal(ctx.exportPhone_('0049151000000', 'de'), '+49151000000');
  assert.equal(ctx.exportPhone_("'4915100000000", 'de'), '+4915100000000');
  assert.equal(ctx.exportPhone_('2025550123', 'us'), '2025550123', 'format inconnu : gardé tel quel');
  assert.equal(ctx.exportPhone_('612345678', ''), '612345678', 'sans pays : gardé tel quel');
  assert.equal(ctx.exportPhone_('', 'fr'), '');
  const withPhones = [['Book number', 'Booked by', 'Check-in', 'Check-out', 'Status', 'Persons', 'Price', 'Booker country', 'Phone number'],
    ['7100000301', 'Doe, Jane', '05/10/2026', '08/10/2026', 'ok', '2', '310.50 EUR', 'fr', '612345678'],
    ['7100000302', 'Ruiz, Ana', '09/10/2026', '11/10/2026', 'ok', '2', '210.00 EUR', 'es', '34600000001']];
  const pp = ctx.parseBookingExport_(ctx.readTableFile_(bx.b64(bx.csv(withPhones, ','))));
  assert.equal(JSON.stringify(pp.records.map(x => x.phone)), JSON.stringify(['+33612345678', '+34600000001']));
  assert.equal(ctx.parseExportDate_('46299'), '2026-10-04', 'date Excel en numéro de série');
  assert.equal(ctx.parseExportDate_('4 oct. 2026'), '2026-10-04');
  assert.equal(ctx.parseExportDate_('Oct 4, 2026'), '2026-10-04');
});

test('Export Booking : rapprochement par numéro, montants nets exacts, total = facture du mois', () => {
  const { env, owner } = setup();
  withInvoice(env);
  const before = env.api(owner, 'load');
  assert.equal(byKey(before, 'booking:7100000001').checkout, '2026-11-07');
  const n0 = before.reservations.length;
  const d = importFile(env, owner, bx.xls(), 'Départ du 2025-11-22 au 2026-11-22.xls');
  const res = d.importResult;
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.message, '5 nouvelle(s), 3 mise(s) à jour, 0 annulée(s), 0 inchangée(s), 0 erreur(s)');
  assert.ok(res.details.some(x => /^Facture octobre 2026 : net identique \(1 201,28 €\)$/.test(x)), res.details.join(' | '));
  // Réservation connue par e-mail : complétée (nom, pays, voyageurs, montant ; le relevé Booking n'a pas le téléphone).
  const r = byKey(d, 'booking:7100000001');
  assert.equal(r.guest, 'Lucas Bernard');
  assert.equal(r.location, 'Belgique');
  assert.equal(r.guestsText, '2 adultes');
  assert.equal(r.amountGross, '360');
  assert.equal(r.amountKind, 'exact');
  // Mois sans facture : 360 − 61,20 − 1,4 % de (360 + 31,91 de taxe) = 5,49.
  assert.equal(r.net, 293.31);
  // Octobre : la somme des nets des départs d'octobre = net de la facture, au centime.
  const oct = d.reservations.filter(x => x.source === 'booking' && x.counted && (x.checkout || '').slice(0, 7) === '2026-10');
  assert.deepEqual(oct.map(x => x.code).sort(), ['7100000101', '7100000102', '7100000103', '7100000104']);
  const sum = Math.round(oct.reduce((s, x) => s + x.net, 0) * 100) / 100;
  assert.equal(sum, 1201.28);
  assert.ok(oct.every(x => x.amountKind === 'exact'));
  // Annulée mais facturée : comptée ; annulée sans frais : statut annulé, rien compté.
  const fee = byKey(d, 'booking:7100000104');
  assert.equal(fee.status, 'cancelled'); assert.equal(fee.keepRevenue, '1'); assert.ok(fee.net > 0);
  const free = byKey(d, 'booking:7100000002');
  assert.equal(free.status, 'cancelled'); assert.equal(free.counted, false);
  // Dates fermées vues dans l'iCal (20-23 déc.) rattachées à la réservation importée.
  assert.equal(byKey(d, 'booking-ical:2026-12-20_2026-12-23'), undefined);
  assert.equal(byKey(d, 'booking:7100000106').origin, 'export');
  assert.equal(d.reservations.length, n0 + 5 - 1);
  assert.equal(d.lastImport.message, res.message);
  assert.match(env.sheet('Journal').data.slice(-1)[0][3], /^5 nouvelle/);
});

test('Export Booking : réimporter le même fichier (.xls, CSV, .xlsx) ne crée aucun doublon', () => {
  const { env, owner } = setup();
  withInvoice(env);
  const d1 = importFile(env, owner, bx.xls());
  const d2 = importFile(env, owner, bx.xls());
  assert.equal(d2.importResult.message, '0 nouvelle(s), 0 mise(s) à jour, 0 annulée(s), 8 inchangée(s), 0 erreur(s)');
  const d3 = importFile(env, owner, bx.csv(), 'export.csv');
  assert.equal(d3.importResult.message, '0 nouvelle(s), 0 mise(s) à jour, 0 annulée(s), 8 inchangée(s), 0 erreur(s)');
  assert.equal(d3.reservations.length, d1.reservations.length);
  const keys = d3.reservations.map(r => r.key);
  assert.equal(new Set(keys).size, keys.length);
  // Une synchro ensuite ne défait rien et ne recrée pas de doublon.
  const d4 = env.api(owner, 'sync');
  assert.equal(byKey(d4, 'booking:7100000001').amountNet, byKey(d1, 'booking:7100000001').amountNet);
  assert.equal(byKey(d4, 'booking:7100000106').checkout, '2026-12-23');
  assert.equal(d4.reservations.filter(r => r.checkin === '2026-12-20' && r.status !== 'cancelled').length, 1);
  const d5 = importFile(env, owner, bx.xlsx(), 'export.xlsx');
  assert.equal(d5.importResult.message, '0 nouvelle(s), 0 mise(s) à jour, 0 annulée(s), 8 inchangée(s), 0 erreur(s)');
});

test('Export Booking : une saisie à la main n’est jamais écrasée', () => {
  const { env, owner } = setup();
  let d = env.api(owner, 'load');
  const r0 = byKey(d, 'booking:7100000003');
  d = env.api(owner, 'saveReservation', Object.assign({}, r0, { guest: 'Hugo (saisi)', amountNet: '999', phone: '0600000000' }));
  d = importFile(env, owner, bx.xls());
  const r = byKey(d, 'booking:7100000003');
  assert.equal(r.guest, 'Hugo (saisi)');
  assert.equal(r.amountNet, '999');
  assert.equal(r.phone, '0600000000');
  assert.equal(r.location, 'Suisse', 'les champs non saisis sont remplis');
  assert.equal(r.checkout, '2026-11-18');
  assert.ok(d.importResult.details.some(x => /^2 valeur\(s\) saisie\(s\) à la main conservée\(s\)$/.test(x)), d.importResult.details.join(' | '));
});

test('Export Booking : erreurs claires (mauvais fichier, ligne illisible, .xls abîmé, gestionnaire)', () => {
  const { env, owner, manager } = setup();
  assert.throws(() => importFile(env, owner, 'Nom;Prénom\nA;B\n', 'x.csv'), /pas un export des réservations Booking.*colonnes lues : Nom, Prénom/);
  assert.throws(() => importFile(env, owner, Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0, 0, 0, 0]), 'x.xls'), /Fichier Excel \.xls illisible/);
  assert.throws(() => env.api(owner, 'importBookingExport', { name: 'x.csv', data: '' }), /Aucun fichier/);
  assert.throws(() => env.api(manager, 'importBookingExport', { name: 'x.xls', data: bx.b64(bx.xls()) }), /Action non autorisée/);
  const t = bx.table();
  t[2][3] = '32/13/2026';
  const d = importFile(env, owner, bx.xls(t));
  assert.equal(d.importResult.ok, false);
  assert.match(d.importResult.message, /1 erreur\(s\)$/);
  assert.ok(d.importResult.details.some(x => /^ligne 3 \(7100000101\) : date d'arrivée illisible « 32\/13\/2026 »$/.test(x)), d.importResult.details.join(' | '));
  assert.equal(byKey(d, 'booking:7100000102').code, '7100000102', 'le reste du fichier est importé');
});

test('Revenus : commissions réelles (Airbnb frais hôte, Booking export) et détail des paiements par mois', () => {
  const { env, owner } = setup();
  withInvoice(env);
  const d = importFile(env, owner, bx.xls());
  // Airbnb : « Frais de service hôte (15.5 % + TVA) -77,70 € » de l'e-mail = commission ; brut = net + commission.
  const a = byKey(d, 'airbnb:HMTEST0001');
  assert.equal(a.commission, '77.7');
  assert.equal(a.commissionAmt, 77.7);
  // Booking : commission + frais de paiement = prix − net.
  const b = byKey(d, 'booking:7100000101');
  assert.equal(Number(b.commission), Math.round((400 - b.net) * 100) / 100);
  const y = d.stats['2026'];
  assert.ok(y.total.commissionBySource.airbnb >= 77.7);
  assert.ok(y.total.commissionBySource.booking > 0);
  assert.equal(y.total.grossKnownBySource.booking, Math.round((y.total.bySource.booking + y.total.commissionBySource.booking) * 100) / 100);
  // Octobre : chaque séjour apparaît avec ses nuits du mois ; la somme des lignes = total du mois.
  const oct = y.months[9];
  const sum = Math.round(oct.items.reduce((s, it) => s + (it.net || 0), 0) * 100) / 100;
  assert.equal(sum, oct.revenue);
  const split = oct.items.find(it => it.id === byKey(d, 'booking:7100000103').id); // 28 sept. → 1er oct. : 3 nuits en septembre
  assert.equal(split, undefined);
  assert.ok(y.months[8].items.some(it => it.id === byKey(d, 'booking:7100000103').id && it.nights === 3));
  const marco = oct.items.find(it => it.id === byKey(d, 'booking:7100000102').id);
  assert.equal(marco.nights, 5);
  assert.equal(marco.net, byKey(d, 'booking:7100000102').net);
});

// Cas réel du 22 nov. 2026 : le relevé garde le tarif des annulations (commission vide) ;
// la 1.5.0 les comptait comme facturées (taux de commission appliqué) → mois gonflés.
test('Export Booking : annulation avec tarif mais sans commission = rien dû, et réimport corrige', () => {
  const { env, owner } = setup();
  withInvoice(env);
  importFile(env, owner, bx.xls());
  // État laissé par la 1.5.0 : annulation comptée dans les revenus.
  const sh = env.sheet('Reservations'); const h = sh.data[0];
  const i = sh.data.findIndex(x => x[h.indexOf('key')] === 'booking:7100000002');
  sh.data[i][h.indexOf('keepRevenue')] = '1';
  sh.data[i][h.indexOf('amountNet')] = '200';
  assert.equal(byKey(env.api(owner, 'load'), 'booking:7100000002').counted, true);
  const d = importFile(env, owner, bx.xls());
  const r = byKey(d, 'booking:7100000002');
  assert.equal(r.keepRevenue, '');
  assert.equal(r.counted, false);
  assert.match(d.importResult.message, /^0 nouvelle\(s\), 1 mise\(s\) à jour/);
  assert.ok(d.importResult.details.some(x => /^Facture octobre 2026 : net identique/.test(x)));
});

// Vrai e-mail Airbnb de 2024 (vérifié le 22 nov. 2026) : pas de « VOUS GAGNEZ », le net est le TOTAL du versement.
test('Airbnb : e-mail de 2024 → net = TOTAL du versement, commission = frais de service', () => {
  const { ctx } = createEnv();
  const body = ['CODE DE CONFIRMATION', 'HMOLD00001', '', 'LE VOYAGEUR A PAYÉ', '90,00 € x 4 nuits 360,00 €', 'Frais de ménage 60,00 €',
    'Frais de service voyageur 0,00 €', 'Taxes de séjour 35,10 €', 'TOTAL (EUR) 455,10 €', '', 'VERSEMENT DE L\'HÔTE',
    '90,00 € x 4 nuits 360,00 €', 'Frais de ménage 60,00 €', 'Frais de service -75,60 €', 'TOTAL (EUR) 344,40 €', '',
    'L\'argent que vous gagnez en tant qu\'hôte vous sera envoyé'].join('\n');
  const p = ctx.parseAirbnbConfirmation_('Réservation confirmée : Ana Test arrive le 20 mai', body, '2024-05-01');
  assert.equal(p.amountNet, '344.4');
  assert.equal(p.paidByGuest, '455.1');
  assert.equal(p.commission, '75.6');
});

test('Booking à venir (pas encore dans l’export) : estimation = nuits × net moyen par nuit des séjours exacts', () => {
  const { env, owner } = setup();
  withInvoice(env);
  const d = importFile(env, owner, bx.xls());
  // 7100000003 (15 → 18 nov.) n'a pas de prix si on le retire de l'export : on simule un séjour à venir sans montant.
  const sh = env.sheet('Reservations'); const h = sh.data[0];
  const add = (key, ci, co) => { const row = h.map(c => ''); row[h.indexOf('id')] = key; row[h.indexOf('key')] = key; row[h.indexOf('source')] = 'booking';
    row[h.indexOf('origin')] = 'email'; row[h.indexOf('status')] = 'confirmed'; row[h.indexOf('checkin')] = ci; row[h.indexOf('checkout')] = co; sh.data.push(row); };
  add('booking:7200000001', '2027-01-10', '2027-01-12');
  add('booking:7200000002', '2027-01-20', '2027-01-26');
  const e = env.api(owner, 'load');
  const two = byKey(e, 'booking:7200000001'), six = byKey(e, 'booking:7200000002');
  assert.equal(two.amountKind, 'estimé');
  assert.ok(two.net > 0);
  assert.equal(Math.round(six.net / six.nights * 100), Math.round(two.net / two.nights * 100), 'même net par nuit');
  assert.ok(six.net > two.net * 2.5, 'un séjour de 6 nuits est estimé ~3× un séjour de 2 nuits');
  const exact = d.reservations.filter(r => r.source === 'booking' && r.amountKind === 'exact' && r.nights && r.counted && r.status !== 'cancelled');
  const avg = exact.reduce((s, r) => s + r.net, 0) / exact.reduce((s, r) => s + r.nights, 0);
  assert.ok(Math.abs(two.net - 2 * avg) < 0.05, two.net + ' vs ' + 2 * avg);
});

// ---------- Objectifs (1.7.0) ----------
// Aujourd'hui = 27 oct. 2026 (FAKE_NOW). Séjours directs : net = prix, pas de commission.
function goalsSetup() {
  const s = setup({ withIcal: false, noSync: true });
  const { env, owner } = s;
  env.api(owner, 'saveReservation', { guest: 'Ami A', checkin: '2026-10-01', checkout: '2026-10-05', amountGross: '400', source: 'direct' });
  env.api(owner, 'saveReservation', { guest: 'Ami B', checkin: '2026-10-28', checkout: '2026-11-02', amountGross: '600', source: 'direct' });
  env.api(owner, 'saveReservation', { guest: 'Fermé', checkin: '2026-10-20', checkout: '2026-10-22', status: 'blocked', source: 'direct' });
  return s;
}

test('Objectifs : réglages (objectif, ménage, charges fixes) ajoutés, modifiés, supprimés, contrôlés', () => {
  const { env, owner } = goalsSetup();
  let d = env.api(owner, 'saveGoal', { monthlyGoal: '2 000 €', cleaningCost: '50' });
  assert.equal(d.settings.monthlyGoal, 2000);
  assert.equal(d.settings.cleaningCost, 50);
  d = env.api(owner, 'saveCharge', { name: 'Loyer', amount: '800' });
  d = env.api(owner, 'saveCharge', { name: 'Électricité', amount: '60,50' });
  assert.deepEqual(d.settings.fixedCharges.map(c => [c.name, c.amount]), [['Loyer', 800], ['Électricité', 60.5]]);
  const elec = d.settings.fixedCharges[1];
  d = env.api(owner, 'saveCharge', { id: elec.id, name: 'Électricité', amount: '70' });
  assert.equal(d.settings.fixedCharges[1].amount, 70);
  assert.equal(d.goals.chargesFixed, 870);
  d = env.api(owner, 'deleteCharge', { id: elec.id });
  assert.deepEqual(d.settings.fixedCharges.map(c => c.name), ['Loyer']);
  assert.throws(() => env.api(owner, 'deleteCharge', { id: elec.id }), /n'existe plus/);
  assert.throws(() => env.api(owner, 'saveCharge', { name: '', amount: '10' }), /donne-lui un nom/);
  assert.throws(() => env.api(owner, 'saveCharge', { name: 'Internet', amount: 'cher' }), /montant en euros/);
  assert.throws(() => env.api(owner, 'saveCharge', { name: 'Internet', amount: '' }), /montant par mois/);
  assert.throws(() => env.api(owner, 'saveGoal', { monthlyGoal: '-5' }), /Objectif mensuel/);
  // Le formulaire général des Réglages ne les efface pas.
  d = env.api(owner, 'saveSettings', Object.assign({}, d.settings, { apartmentName: 'Nouveau nom', monthlyGoal: undefined, fixedCharges: undefined }));
  assert.equal(d.settings.monthlyGoal, 2000);
  assert.equal(d.settings.fixedCharges.length, 1);
  // Vide = plus d'objectif.
  d = env.api(owner, 'saveGoal', { monthlyGoal: '0' });
  assert.equal(d.settings.monthlyGoal, 0);
  assert.equal(d.goals.goal, 0, '0 = tout couvrir, pas « pas d\'objectif »');
  d = env.api(owner, 'saveGoal', { monthlyGoal: '' });
  assert.equal(d.goals.goal, null);
  assert.equal(d.goals.current.resteAFaire, null);
});

test('Objectifs : brut − commissions − charges = net, nuits louées / fermées / libres passées / à venir, reste à faire', () => {
  const { env, owner } = goalsSetup();
  env.api(owner, 'saveGoal', { monthlyGoal: '2000', cleaningCost: '50' });
  const d = env.api(owner, 'saveCharge', { name: 'Loyer', amount: '800' });
  const g = d.goals;
  assert.equal(g.months.length, 14);
  assert.equal(g.months[0].ym, '2025-11');
  assert.equal(g.months[13].ym, '2026-12');
  const oct = g.months.find(m => m.ym === '2026-10');
  assert.ok(oct.current);
  // 400 € (4 nuits) + 4 nuits sur 5 du séjour de 600 € = 880 €. Ménage : 1 départ en octobre (le 5).
  assert.equal(oct.brut, 880);
  assert.equal(oct.commissions, 0);
  assert.equal(oct.cleaningCount, 1);
  assert.equal(oct.charges, 850);
  assert.equal(oct.net, 30);
  assert.equal(oct.ecart, -1970);
  // 31 nuits : 8 louées, 2 fermées (20-21), 20 libres passées (avant le 27), 1 libre à venir (le 27 au soir).
  assert.deepEqual(oct.nights, { booked: 8, closed: 2, freePast: 20, freeFuture: 1, days: 31 });
  assert.equal(oct.avgNetPerNight, 110);
  assert.ok(oct.complete);
  const nov = g.months.find(m => m.ym === '2026-11');
  assert.equal(nov.net, 120 - 800 - 50);
  assert.deepEqual(nov.nights, { booked: 1, closed: 0, freePast: 0, freeFuture: 29, days: 30 });
  assert.equal(g.months[0].net, -800, 'mois sans séjour : charges fixes seules');
  assert.deepEqual(g.current, { ym: '2026-10', net: 30, objectif: 2000, progressPct: 2, resteAFaire: 1970, perNight: 110,
    nightsNeeded: 18, nightsFreeFuture: 1, reachable: false });
});

test('Objectifs : données incomplètes signalées (sans montant, estimé, nuits Booking inconnues, commission inconnue)', () => {
  const { ctx } = createEnv();
  const stats = { 2026: { months: Array.from({ length: 12 }, () => ({ revenue: 0, estimated: 0, commission: 0, nights: 0, missing: 0, items: [] })) } };
  stats[2026].months[8] = { revenue: 500, estimated: 200, commission: 0, nights: 3, missing: 1,
    items: [{ id: 'b1', source: 'booking', nights: 0, net: 300, commission: null }, { id: 'b2', source: 'booking', nights: 3, net: 200, commission: null }] };
  const rows = [
    { checkin: '2026-09-10', checkout: '', status: 'confirmed', hidden: '' },
    { checkin: '2026-09-20', checkout: '2026-09-23', status: 'confirmed', hidden: '' }
  ];
  const g = JSON.parse(JSON.stringify(ctx.goalsReport_(rows, stats, [], { monthlyGoal: '', fixedCharges: [], cleaningCost: '' }, '2026-10-27')));
  const sep = g.months.find(m => m.ym === '2026-09');
  assert.equal(sep.complete, false);
  assert.equal(sep.avgNetPerNight, null, 'nuits inconnues : pas de moyenne fausse');
  assert.equal(sep.notes.length, 4);
  assert.match(sep.notes.join(' '), /sans montant.*estimés.*sans date de départ.*Commission inconnue/);
  assert.equal(g.goal, null);
  assert.equal(g.current.nightsNeeded, null);
  // Objectif 0 = « tout couvrir » : c'est un vrai objectif, pas « pas d'objectif ».
  const z = JSON.parse(JSON.stringify(ctx.goalsReport_(rows, stats, [], { monthlyGoal: 0, fixedCharges: [{ name: 'Crédit', amount: 1000 }], cleaningCost: '' }, '2026-10-27')));
  assert.equal(z.goal, 0);
  assert.equal(z.current.objectif, 0);
  assert.equal(z.current.resteAFaire, Math.max(0, -z.current.net), 'il manque ce qui sépare le net de 0');
  assert.equal(z.current.progressPct, z.current.net >= 0 ? 100 : 0);
  assert.equal(z.months[0].ecart, z.months[0].net);
});

test('Objectifs : jamais chez la gestionnaire (filtré serveur), ni dans l’aperçu de sa page', () => {
  const { env, owner, manager } = goalsSetup();
  env.api(owner, 'saveGoal', { monthlyGoal: '2000', cleaningCost: '50' });
  env.api(owner, 'saveCharge', { name: 'Loyer', amount: '800' });
  env.api(owner, 'createPosteLink');
  for (const m of [env.api(manager, 'load'), env.api(owner, 'previewManager')]) {
    const txt = JSON.stringify(m);
    assert.equal(m.goals, undefined);
    for (const bad of ['monthlyGoal', 'fixedCharges', 'cleaningCost', 'Loyer', 'poste']) assert.ok(!txt.includes(bad), 'gestionnaire voit : ' + bad);
  }
  for (const a of ['saveGoal', 'saveCharge', 'deleteCharge', 'createPosteLink', 'revokePosteLink']) {
    assert.throws(() => env.api(manager, a, { monthlyGoal: '1' }), /non autorisée/);
  }
});

test('Poste de commande : lien en lecture seule (JSON du résumé), changé, retiré ; aucun nom ni téléphone', () => {
  const { env, owner } = goalsSetup();
  env.api(owner, 'saveGoal', { monthlyGoal: '2000', cleaningCost: '50' });
  let d = env.api(owner, 'saveCharge', { name: 'Loyer', amount: '800' });
  assert.equal(d.posteUrl, '');
  const get = t => { const o = env.ctx.doGet({ parameter: { poste: t } }); assert.equal(o.getMimeType(), 'JSON'); return JSON.parse(o.getContent()); };
  assert.deepEqual(get('faux'), { ok: false, error: 'Lien invalide ou retiré.' });
  assert.equal(get('').ok, false, 'sans lien créé, un jeton vide ne passe pas');
  d = env.api(owner, 'createPosteLink');
  assert.match(d.posteUrl, /^https:\/\/script\.google\.com\/macros\/s\/TEST\/exec\?poste=[0-9a-f]{64}$/);
  const tok = d.posteUrl.split('poste=')[1];
  assert.notEqual(tok, owner);
  const j = get(tok);
  assert.equal(j.ok, true);
  assert.equal(j.currency, 'EUR');
  assert.equal(j.goal, 2000);
  assert.equal(j.months.length, 14);
  const oct = j.months.find(m => m.ym === '2026-10');
  assert.deepEqual(oct, { ym: '2026-10', brut: 880, commissions: 0, charges: 850, chargesFixed: 800, cleaning: 50, net: 30, objectif: 2000, ecart: -1970, estimated: 0,
    nightsBooked: 8, nightsClosed: 2, nightsFreePast: 20, nightsFreeFuture: 1, days: 31, avgNetPerNight: 110, complete: true, notes: [] });
  assert.equal(j.current.resteAFaire, 1970);
  const raw = JSON.stringify(j);
  for (const bad of ['Ami', 'Fermé', 'phone', 'guest', 'Loyer', owner]) assert.ok(!raw.includes(bad), 'le Poste reçoit : ' + bad);
  // Le lien propriétaire ne sert pas de jeton Poste ; le jeton Poste n'ouvre pas l'appli.
  assert.equal(get(owner).ok, false);
  assert.equal(env.ctx.roleFor_(tok), '');
  // Changer le lien : l'ancien ne marche plus. Retirer : plus aucun.
  d = env.api(owner, 'createPosteLink');
  const tok2 = d.posteUrl.split('poste=')[1];
  assert.equal(get(tok).ok, false);
  assert.equal(get(tok2).ok, true);
  d = env.api(owner, 'revokePosteLink');
  assert.equal(d.posteUrl, '');
  assert.equal(get(tok2).ok, false);
});

test('Comparaison de jetons en temps constant', () => {
  const { ctx } = createEnv();
  assert.equal(ctx.safeEqual_('abc', 'abc'), true);
  assert.equal(ctx.safeEqual_('abc', 'abd'), false);
  assert.equal(ctx.safeEqual_('ab', 'abc'), false);
  assert.equal(ctx.safeEqual_('abcd', 'abc'), false);
  assert.equal(ctx.safeEqual_('', ''), false);
  assert.equal(ctx.safeEqual_(undefined, null), false);
});

// ---------- 1.8.0 : ce qui est affiché = ce qui est versé (montants inventés, structures réelles) ----------
const near = (a, b, m) => assert.ok(Math.abs(a - b) < 0.005, (m || '') + ' ' + a + ' ≠ ' + b);
const PAY_OLD = '<table><tr><th>Type</th><th>Détails</th><th>Montant</th></tr>' +
  '<tr><td>Resolution Adjustment</td><td><p>10/25/2026 - 10/29/2026</p><p>Resolution Adjustment</p><p>Référence de l\'annonce : 1</p></td><td>-20,00&nbsp;€ EUR</td></tr>' +
  '<tr><td>Home</td><td><p>10/25/2026 - 10/29/2026</p><p>HMTEST0001 - Jean Dupont - Appartement</p></td><td>420,00 € EUR</td></tr>' +
  '<tr><td>Cancellation Fee</td><td><p>07/29/2026 - 08/01/2026</p><p>HMZZZZ0009 - X Y - Appartement</p></td><td>-45,00 €</td></tr>' +
  '<tr><td>Montant payé (EUR)</td><td>355,00 €</td></tr></table>';
const PAY_NEW = 'Un montant de 1 174,50 € EUR a été envoyé aujourd\'hui\n\nCompte bancaire\n\nDétails\n\nA B -30,00 € EUR\n\nRégularisation de la résolution • 25/10/2026 - 29/10/2026\n\nAppart (1)\n\nHMTEST0001\n\n' +
  'C D 1 204,50 € EUR\n\nLogement • 11/12/2026 - 13/12/2026\n\nAppart (1)\n\nHMTEST0003\n\nMontant total payé : 1 174,50 € EUR\n';

test('Versement Airbnb : ancienne et nouvelle mise en page, dates mois/jour ou jour/mois, somme contrôlée', () => {
  const { ctx } = createEnv();
  const n = ctx.parseAirbnbPayout_('Nous avons envoyé un versement de 1 174,50 € EUR', PAY_NEW);
  assert.deepEqual(JSON.parse(JSON.stringify(n.lines)), [
    { kind: 'adjust', code: 'HMTEST0001', checkin: '2026-10-25', checkout: '2026-10-29', label: 'Régularisation de la résolution', amount: -30 },
    { kind: 'stay', code: 'HMTEST0003', checkin: '2026-12-11', checkout: '2026-12-13', label: 'Logement', amount: 1204.5 }]);
  const html = ctx.htmlLines_({ payload: { mimeType: 'text/html', body: { data: Array.from(Buffer.from(PAY_OLD)) } } });
  const o = ctx.parseAirbnbPayout_('Un versement de 355,00 € a été envoyé', html);
  assert.deepEqual(Array.from(o.lines, l => [l.kind, l.code, l.checkin, l.amount].join('|')),
    ['adjust||2026-10-25|-20', 'stay|HMTEST0001|2026-10-25|420', 'adjust|HMZZZZ0009|2026-07-29|-45']);
  assert.equal(ctx.parseAirbnbPayout_('Un versement de 356,00 € a été envoyé', html).lines.length, 0, 'somme ≠ total : détail refusé');
  assert.equal(ctx.parseAirbnbPayout_('Vos versements sont interrompus', ''), null);
});

test('Versements Airbnb lus à la synchro : montant réel, retenue sur le bon séjour, frais sans séjour au mois du versement', () => {
  const { env, owner } = setup();
  env.gmail.messages.push(
    { id: 'pay1', from: 'express@airbnb.com', date: '2026-10-26T10:00:00Z', subject: 'Un versement de 355,00 € a été envoyé', body: 'Un versement de 355,00 € vous a été émis.', html: PAY_OLD },
    { id: 'pay2', from: 'automated@airbnb.com', date: '2026-10-26T11:00:00Z', subject: 'Vos versements ont été interrompus', body: 'x' });
  let d = env.api(owner, 'sync');
  const r = byKey(d, 'airbnb:HMTEST0001');
  assert.equal(r.paid, 420); assert.equal(r.adjust, -20); assert.equal(r.net, 400, 'séjour modifié : 420 versés − 20 retenus');
  const oct = d.stats['2026'].months[9];
  assert.equal(oct.revenue, 355, 'revenu du mois = argent reçu');
  assert.ok(oct.items.some(i => i.label === 'Cancellation Fee (HMZZZZ0009)' && i.net === -45));
  const n = env.sheet('Versements').data.length, gets = env.gmail.gets;
  d = env.api(owner, 'sync');
  assert.equal(env.sheet('Versements').data.length, n, 'jamais compté deux fois');
  assert.equal(d.stats['2026'].months[9].revenue, 355);
  // Montant net saisi à la main : gardé.
  d = env.api(owner, 'saveReservation', Object.assign({}, byKey(d, 'airbnb:HMTEST0001'), { amountNet: '390' }));
  assert.equal(byKey(d, 'airbnb:HMTEST0001').net, 370);
});

test('Versement Booking saisi : nuits, ménage, commission et taxe de séjour retrouvés au centime', () => {
  const { env } = setup();
  const s = env.ctx.getSettings_();
  // 2 nuits à 100 + ménage 50 ; taxe 17,73 ; total 267,73 ; commission 42,50 ; frais 3,75 → 221,48 versés.
  const direct = env.ctx.bookingBreakdown_(s, 250, 50, null);
  assert.deepEqual([direct.tax, direct.commission, direct.net, direct.expected], [17.73, 46.25, 203.75, 221.48]);
  const back = env.ctx.bookingBreakdown_(s, null, 50, 221.48);
  assert.deepEqual([back.gross, back.tax, back.commission, back.net], [250, 17.73, 46.25, 203.75]);
  for (let nights = 1; nights <= 16; nights++) for (const price of [59.33, 63, 71.1, 119]) for (const c of [0, 50]) {
    const g = Math.round((nights * price + c) * 100) / 100, a = env.ctx.bookingBreakdown_(s, g, c, null), b = env.ctx.bookingBreakdown_(s, null, c, a.expected);
    near(b.net + b.tax, a.expected, 'net + taxe = versement'); assert.ok(Math.abs(b.gross - g) <= 0.02 && Math.abs(b.net - a.net) <= 0.01, nights + '×' + price);
  }
});

test('Versement Booking : à confirmer, saisi (texte de la notification collé), modifié, retiré ; jamais chez la gestionnaire', () => {
  const { env, owner, manager } = setup();
  env.gmail.messages.push({ id: 'bk9', from: 'noreply@booking.com', date: '2026-10-24T10:00:00Z', subject: 'Booking.com - Nouvelle réservation ! (7100000900, samedi 24 octobre 2026)', body: '' },
    { id: 'bk9m', from: '7100000900-x@guest.booking.com', date: '2026-10-25T10:00:00Z', subject: 'ZOE TEST nous a envoyé ce message',
      body: require('./fixtures/emails').GUEST_MSG.replace(/7100000001/g, '7100000900').replace(/ANA LOPEZ/g, 'ZOE TEST').replace('mercredi 4 novembre 2026', 'samedi 24 octobre 2026').replace('samedi 7 novembre 2026', 'lundi 26 octobre 2026') });
  let d = env.api(owner, 'saveSettings', Object.assign({}, env.api(owner, 'sync').settings, { bookingCleaningSince: '2026-10-01' }));
  const id = byKey(d, 'booking:7100000900').id;
  assert.ok(d.payoutsToConfirm.includes(id));
  assert.throws(() => env.api(owner, 'savePayout', { id, amount: 'abc' }), /montant reçu/);
  assert.throws(() => env.api(manager, 'savePayout', { id, amount: '10' }), /non autorisée/);
  d = env.api(owner, 'savePayout', { id, amount: 'Nous vous avons envoyé € 221.48.' });
  let r = byKey(d, 'booking:7100000900');
  assert.deepEqual([r.paid, r.net, r.tax, r.commissionAmt, r.amountKind], [221.48, 203.75, 17.73, 46.25, 'exact']);
  assert.ok(!d.payoutsToConfirm.includes(id));
  assert.equal(d.stats['2026'].total.tax, 17.73);
  assert.ok(!/221\.48|203\.75|Versement/.test(JSON.stringify(env.api(manager, 'load'))));
  d = env.api(owner, 'savePayout', { id, amount: '230,00' });
  assert.equal(byKey(d, 'booking:7100000900').paid, 230);
  assert.equal(env.sheet('Versements').data.filter(x => x[0] === 'booking:7100000900').length, 1);
  d = env.api(owner, 'deletePayout', { id });
  r = byKey(d, 'booking:7100000900');
  assert.equal(r.paid, null); assert.notEqual(r.amountKind, 'exact');
  assert.throws(() => env.api(owner, 'deletePayout', { id }), /Aucun versement/);
});

test('Booking : indemnité client (facture D11) déduite du séjour ; « Coûts de transaction » des anciennes factures comptés', () => {
  const { env, owner } = setup();
  const claim = 'Numéro de facture :\nDate : 1660000009\n03/11/2026\nDescription\nMontant\nD11 - Indemnisation/Frais de réclamation payés en votre nom relatifs à EUR 40,25\nla réservation n° 7100000001 - Réclamation 2026-11-04 / 2026-11-07\nMontant total dû EUR 40,25';
  let d = env.api(owner, 'saveReservation', Object.assign({}, byKey(env.api(owner, 'load'), 'booking:7100000001'), { amountGross: '450' }));
  env.gmail.messages.push({ id: 'claim1', from: 'noreply@booking.com', date: '2026-10-27T09:00:00Z', subject: 'Booking.com Invoice 1660000009', body: '', attachment: claim });
  d = env.api(owner, 'sync');
  assert.doesNotMatch(d.lastSync.message, /illisible/);
  assert.equal(byKey(d, 'booking:7100000001').net, 326.39, '366,64 − 40,25');
  d = env.api(owner, 'sync');
  assert.equal(byKey(d, 'booking:7100000001').net, 326.39, 'une seule fois');
  const old = 'Période : 01/10/2025 - 31/10/2025\nCoûts de transaction EUR 3,10\nRéservations EUR 200,00 EUR 34,00\nMontant total dû EUR 37,10';
  assert.equal(env.ctx.parseBookingInvoice_(old, 'Booking.com Invoice 1640000001').paymentFees, '3.1');
  // Déjà enregistrée sans ses frais par une ancienne version : déduits du total.
  env.sheet('FacturesBooking').data.push(['1640000002', '2025-09-01', '2025-09-30', '200', '34', '0', '37.1', 'zz', '']);
  assert.equal(env.ctx.readInvoices_().filter(i => i.number === '1640000002')[0].paymentFees, '3.1');
});

test('Booking : facture arrivée après l’import → séjours du mois recalés, total = facture au centime', () => {
  const { env, owner } = setup();
  let d = importFile(env, owner, bx.xls(), 'x.xls');
  withInvoice(env);
  d = env.api(owner, 'load');
  const oct = d.reservations.filter(x => x.source === 'booking' && x.counted && (x.checkout || '').slice(0, 7) === '2026-10');
  near(oct.reduce((t, x) => t + x.net, 0), 1201.28);
});

test('Versements Airbnb (1.8.1) : e-mail en anglais, séjour payé absent du planning, séjour jamais payé, e-mails écartés relus', () => {
  const { env, owner } = setup();
  const EN = '<table><tr><th>Type</th><th>Details</th><th>Amount</th></tr><tr><td>Reservation</td><td><p>02/06/2026 - 02/08/2026</p><p>HMZZZZ0007 - A B - Flat</p></td><td>147,60 €</td></tr><tr><td>Amount paid (EUR)</td><td>147,60 €</td></tr></table>';
  env.gmail.messages.push({ id: 'en1', from: 'express@airbnb.com', date: '2026-02-07T10:00:00Z', subject: 'A 147,60 € payout was sent', body: 'x', html: EN });
  env.sheet('Versements').data.push(['en1', '', 'autre', '0', '[]', '']);
  const d = env.api(owner, 'sync');
  const row = env.sheet('Versements').data.filter(x => x[0] === 'en1');
  assert.equal(row.length, 1); assert.equal(row[0][2], 'airbnb');
  assert.match(row[0][4], /"checkin":"2026-02-06","checkout":"2026-02-08"/);
  const feb = d.stats['2026'].months[1];
  assert.equal(feb.revenue, 147.6);
  assert.match(feb.items[0].label, /absent du planning \(HMZZZZ0007\)/);
  // Séjours passés sans versement alors que les autres sont lus : 0 €, signalés ; séjour en cours : inchangé.
  const past = d.reservations.filter(r => r.source === 'airbnb' && r.counted && r.checkin < '2026-10-10');
  assert.ok(past.length && past.every(r => r.unpaid && r.net === 0));
  const cur = byKey(d, 'airbnb:HMTEST0001');
  assert.ok(!cur.unpaid); assert.equal(cur.net, 412.3);
  // Montant saisi à la main : respecté.
  const e = env.api(owner, 'saveReservation', Object.assign({}, past[0], { amountNet: '99' }));
  assert.equal(byKey(e, past[0].key).net, 99);
});
