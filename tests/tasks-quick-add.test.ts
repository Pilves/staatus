import { describe, expect, it } from 'vitest';
import { parseQuickAdd, type QuickAddInput } from '@/modules/tasks/quick-add';

/**
 * The Ask dock's quick-add parser (, decision E1). Pure, so every
 * case pins today (Tuesday 2026-10-27 unless a case says otherwise) and now.
 */
const people = [
  { id: 'mari', firstName: 'Mari', lastName: 'Tamm' },
  { id: 'mari-liis', firstName: 'Mari-Liis', lastName: 'Kask' },
  { id: 'marten', firstName: 'Märten', lastName: 'Õunapuu' },
  { id: 'juri', firstName: 'Jüri', lastName: 'Šmidt' },
  { id: 'anna-k', firstName: 'Anna', lastName: 'Kask' },
  { id: 'anna-m', firstName: 'Anna', lastName: 'Mets' },
];
const sections = [
  { id: 'opening', name: 'Opening' },
  { id: 'during', name: 'During shift' },
  { id: 'closing', name: 'Closing' },
  { id: 'close', name: 'Close' },
  { id: 'doors', name: 'Before doors' },
  { id: 'pre', name: 'Pre-open' },
  { id: 'kook', name: 'Köök' },
];

const parse = (text: string, over: Partial<QuickAddInput> = {}) =>
  parseQuickAdd({ text, today: '2026-10-27', now: '00:00', people, sections, locale: 'en', ...over });

/** Offsets of `part` in `text`, as a token reports them. */
const at = (text: string, part: string) => ({ start: text.indexOf(part), end: text.indexOf(part) + part.length });

describe('dates, EN and ET in either locale', () => {
  it.each([
    ['today', '2026-10-27'], ['täna', '2026-10-27'], ['TOMORROW', '2026-10-28'], ['homme', '2026-10-28'],
    ['yesterday', '2026-10-26'], ['eile', '2026-10-26'],
    // A weekday is its next occurrence, today included.
    ['tue', '2026-10-27'], ['Tuesday', '2026-10-27'], ['teisipäev', '2026-10-27'], ['tei', '2026-10-27'],
    ['wed', '2026-10-28'], ['wednesday', '2026-10-28'], ['kolmapäeval', '2026-10-28'], ['kol', '2026-10-28'],
    ['thu', '2026-10-29'], ['neljapäev', '2026-10-29'], ['nel', '2026-10-29'],
    ['fri', '2026-10-30'], ['Friday', '2026-10-30'], ['reede', '2026-10-30'], ['Reedel', '2026-10-30'], ['ree', '2026-10-30'],
    ['sat', '2026-10-31'], ['laupäev', '2026-10-31'], ['lau', '2026-10-31'],
    ['sun', '2026-11-01'], ['pühapäev', '2026-11-01'], ['puhapaev', '2026-11-01'], ['püh', '2026-11-01'],
    ['mon', '2026-11-02'], ['monday', '2026-11-02'], ['esmaspäev', '2026-11-02'], ['esm', '2026-11-02'],
    // `next` is that day in the following Monday–Sunday week.
    ['next fri', '2026-11-06'], ['Next Friday', '2026-11-06'], ['järgmine reede', '2026-11-06'],
    ['järgmisel reedel', '2026-11-06'], ['next tue', '2026-11-03'], ['next mon', '2026-11-02'],
    ['+3d', '2026-10-30'], ['+2w', '2026-11-10'], ['+0d', '2026-10-27'],
    ['28.10', '2026-10-28'], ['28.10.', '2026-10-28'], ['28/10', '2026-10-28'],
    ['28.10.2027', '2027-10-28'], ['28/10/2027', '2027-10-28'], ['5.1.2027', '2027-01-05'],
    // Without a year: this year unless more than 30 days past.
    ['24.10', '2026-10-24'], ['27.09', '2026-09-27'], ['26.09', '2027-09-26'], ['5.1.', '2027-01-05'],
  ])('%s is due %s', (text, dueOn) => {
    for (const locale of ['en', 'et'] as const) {
      expect(parse(text, { locale })).toEqual({
        title: '', assigneeId: null, sectionId: null, newSectionName: null, dueOn, dueTime: null,
        tokens: [{ kind: 'date', dueOn, start: 0, end: text.length }], problems: [],
      });
    }
  });

  it.each([
    // Sunday: plain and `next` Monday are both tomorrow; `next sun` is a week on.
    ['2026-11-01', 'mon', '2026-11-02'], ['2026-11-01', 'next mon', '2026-11-02'],
    ['2026-11-01', 'sun', '2026-11-01'], ['2026-11-01', 'next sun', '2026-11-08'],
    ['2026-11-01', 'järgmine pühapäev', '2026-11-08'],
    ['2026-11-02', 'mon', '2026-11-02'], ['2026-11-02', 'next mon', '2026-11-09'],
    // Month and year rollover.
    ['2026-10-31', 'tomorrow', '2026-11-01'], ['2026-10-31', '+3d', '2026-11-03'],
    ['2026-12-31', 'homme', '2027-01-01'], ['2026-12-31', 'fri', '2027-01-01'],
    ['2026-12-31', 'next mon', '2027-01-04'], ['2026-12-31', '+2w', '2027-01-14'],
    ['2026-12-20', '5.1.', '2027-01-05'], ['2026-12-20', '5/1', '2027-01-05'], ['2027-01-10', '24.12', '2027-12-24'],
    // Leap day.
    ['2028-02-28', 'tomorrow', '2028-02-29'], ['2028-03-01', 'eile', '2028-02-29'],
    ['2026-10-27', '29.02.2028', '2028-02-29'], ['2027-12-15', '29.02', '2028-02-29'],
  ])('from %s, %s is due %s', (today, text, dueOn) => {
    expect(parse(text, { today }).dueOn).toBe(dueOn);
  });

  it.each(['31.02', '29.02.2027', '29.02', '32.10', '28.13', '0/10', '1.5', '+3m', 'fri^', 'tomorrow-', '_fri', 'next fri-', 'tomorrows', 'nextfri', 'next week'])(
    '%s is not a date and stays in the title',
    (text) => {
      const result = parse(`Order flour ${text}`);
      expect(result).toMatchObject({ title: `Order flour ${text}`, dueOn: null, dueTime: null, tokens: [] });
    },
  );
});

describe('times', () => {
  it.each([
    ['7:30', '07:30'], ['07:30', '07:30'], ['19:00', '19:00'], ['0:00', '00:00'],
    ['7pm', '19:00'], ['7PM', '19:00'], ['7am', '07:00'], ['7.30pm', '19:30'], ['7:30pm', '19:30'],
    ['12pm', '12:00'], ['12am', '00:00'],
  ])('%s is %s, today', (text, dueTime) => {
    for (const locale of ['en', 'et'] as const) {
      expect(parse(text, { locale })).toMatchObject({
        title: '', dueOn: '2026-10-27', dueTime, tokens: [{ kind: 'time', dueTime, start: 0, end: text.length }],
      });
    }
  });

  it.each([
    ['at 7.30', '07:30'], ['kl 07.30', '07:30'], ['kell 7.30', '07:30'], ['KELL 19.00', '19:00'],
    // A marker before any time joins its token.
    ['at 7:30', '07:30'], ['at 7pm', '19:00'], ['kell 7.30pm', '19:30'],
  ])('%s is %s, the marker part of the token', (text, dueTime) => {
    expect(parse(text)).toMatchObject({
      title: '', dueOn: '2026-10-27', dueTime, tokens: [{ kind: 'time', dueTime, start: 0, end: text.length }],
    });
  });

  it.each(['24:00', '7:60', '7:5', '13pm', '0am', '7', '1930', '7:30_', '-7pm', '7.30', '07.30', 'kell 24.00', 'at 7.5'])('%s is not a time', (text) => {
    expect(parse(`Call ${text}`)).toMatchObject({ title: `Call ${text}`, dueOn: null, dueTime: null, tokens: [] });
  });

  it.each([
    ['7:30', '12:00', '2026-10-28'], ['11:59', '12:00', '2026-10-28'], ['12:00', '12:00', '2026-10-27'],
    ['12:01', '12:00', '2026-10-27'], ['7pm', '19:30', '2026-10-28'],
  ])('%s with no date at %s is due %s', (text, now, dueOn) => {
    expect(parse(text, { now })).toMatchObject({ dueOn, tokens: [{ kind: 'time' }] });
  });

  it('rolls a past time into next year on 31 December', () => {
    expect(parse('7:30', { today: '2026-12-31', now: '23:00' }).dueOn).toBe('2027-01-01');
  });

  it('keeps an explicit date even when the time has passed', () => {
    expect(parse('fri 7:30', { now: '12:00' })).toMatchObject({ dueOn: '2026-10-30', dueTime: '07:30' });
    expect(parse('7:30 yesterday', { now: '12:00' })).toMatchObject({ dueOn: '2026-10-26', dueTime: '07:30' });
  });

  it('reads d.mm as a date, and as a time only after at, kl or kell, in either locale', () => {
    for (const locale of ['en', 'et'] as const) {
      expect(parse('12.10', { locale })).toMatchObject({ dueOn: '2026-10-12', dueTime: null });
      expect(parse('1.11', { locale })).toMatchObject({ dueOn: '2026-11-01', dueTime: null });
      expect(parse('kell 12.10', { locale })).toMatchObject({ dueOn: '2026-10-27', dueTime: '12:10' });
      expect(parse('12:10', { locale }).dueTime).toBe('12:10');
      expect(parse('12/10', { locale })).toMatchObject({ dueOn: '2026-10-12', dueTime: null });
    }
  });

  it('reads quantities as text', () => {
    const text = 'Order 2.50 kg flour and 3.50 sugar at 10';
    expect(parse(text)).toEqual({
      title: text, assigneeId: null, sectionId: null, newSectionName: null, dueOn: null, dueTime: null, tokens: [], problems: [],
    });
  });

  it.each(['7:00', '7am', '24:00', '', 'noon', '07:00:00'])('leaves times as text when now is %j', (now) => {
    expect(parse('Mop 7:30 fri', { now })).toMatchObject({ title: 'Mop 7:30', dueOn: '2026-10-30', dueTime: null, tokens: [{ kind: 'date' }] });
  });
});

describe('people', () => {
  it.each([
    ['@Mari', 'mari'], // exact first name beats Mari-Liis
    ['@mari_liis', 'mari-liis'], ['@Mari-Liis', 'mari-liis'], ['@Mari_L', 'mari-liis'],
    ['@marten', 'marten'], ['@MÄRTEN', 'marten'], ['@Marten_Ounapuu', 'marten'], ['@märten_õ', 'marten'],
    ['@juri', 'juri'], ['@Jüri_Šmidt', 'juri'], ['@JURI_SMIDT', 'juri'],
    ['@Anna_M', 'anna-m'], ['@anna_kask', 'anna-k'],
  ])('%s is %s', (text, personId) => {
    expect(parse(`Wipe ${text}`)).toMatchObject({
      title: 'Wipe', assigneeId: personId, problems: [],
      tokens: [{ kind: 'person', personId, start: 5, end: 5 + text.length }],
    });
  });

  it.each([
    ['@Mar', ['mari', 'mari-liis', 'marten']],
    ['@Anna', ['anna-k', 'anna-m']],
    ['@anna_', ['anna-k', 'anna-m']],
  ])('%s is ambiguous', (text, candidates) => {
    expect(parse(`Wipe ${text}`)).toEqual({
      title: 'Wipe', assigneeId: null, sectionId: null, newSectionName: null, dueOn: null, dueTime: null, tokens: [],
      problems: [{ kind: 'ambiguous_person', text: text.slice(1), candidates, start: 5, end: 5 + text.length }],
    });
  });

  it.each(['@Xyz', '@Mari_Kask', '@Liis'])('%s is unknown', (text) => {
    expect(parse(`Wipe ${text}`)).toMatchObject({
      title: 'Wipe', assigneeId: null, tokens: [],
      problems: [{ kind: 'unknown_person', text: text.slice(1), start: 5, end: 5 + text.length }],
    });
  });

  it('reports a first-name match and another full-name match as ambiguous', () => {
    const marid = [people[1], { id: 'lepik', firstName: 'Mari', lastName: 'Lepik' }];
    expect(parse('@Mari_L', { people: marid }).problems).toMatchObject([{ kind: 'ambiguous_person', candidates: ['mari-liis', 'lepik'] }]);
    expect(parse('@Mari_Le', { people: marid }).assigneeId).toBe('lepik');
    expect(parse('@Mari_Li', { people: marid }).assigneeId).toBe('mari-liis');
  });

  it('reports an unknown person even with no one to match', () => {
    expect(parse('@Mari', { people: [] }).problems).toEqual([{ kind: 'unknown_person', text: 'Mari', start: 0, end: 5 }]);
  });
});

describe('sections', () => {
  it.each([
    ['#opening', 'opening', 'Opening'], ['#Before-doors', 'doors', 'Before doors'], ['#before_doors', 'doors', 'Before doors'],
    ['#BEF', 'doors', 'Before doors'], ['#during', 'during', 'During shift'], ['#close', 'close', 'Close'],
    ['#Pre-open', 'pre', 'Pre-open'], ['#pre_open', 'pre', 'Pre-open'], ['#kook', 'kook', 'Köök'], ['#KÖÖK', 'kook', 'Köök'],
  ])('%s is %s', (text, sectionId, name) => {
    expect(parse(`Mop ${text}`)).toMatchObject({
      title: 'Mop', sectionId, newSectionName: null,
      tokens: [{ kind: 'section', sectionId, name, start: 4, end: 4 + text.length }],
    });
  });

  it.each([['#Deep-clean', 'Deep clean'], ['#deep_clean', 'deep clean'], ['#Pööning', 'Pööning']])(
    '%s proposes the new section %s',
    (text, name) => {
      expect(parse(`Mop ${text}`)).toMatchObject({
        title: 'Mop', sectionId: null, newSectionName: name,
        tokens: [{ kind: 'section', sectionId: null, name, start: 4, end: 4 + text.length }],
      });
    },
  );

  it.each([
    ['#clos', ['closing', 'close']], // Closing and Close both start with it
    ['#Cl', ['closing', 'close']],
  ])('%s is ambiguous, never a new section', (text, candidates) => {
    expect(parse(`Mop ${text}`)).toEqual({
      title: 'Mop', assigneeId: null, sectionId: null, newSectionName: null, dueOn: null, dueTime: null, tokens: [],
      problems: [{ kind: 'ambiguous_section', text: text.slice(1), candidates, start: 4, end: 4 + text.length }],
    });
  });
});

describe('boundaries and escapes', () => {
  it.each([
    'Reply to email@host.com', 'Fix a#b', 'Meet @ 7', 'Print # sign', '(@Mari) lunch', '@@Mari', '##Opening',
    // `#` needs a letter, so `` is a rank, not a section.
    '#1 priority',
  ])('%s has no tokens', (text) => {
    expect(parse(text)).toEqual({
      title: text, assigneeId: null, sectionId: null, newSectionName: null, dueOn: null, dueTime: null, tokens: [], problems: [],
    });
  });

  it.each([
    ['Buy \\#2 pencils for \\@Mari', 'Buy #2 pencils for @Mari'],
    ['\\#Opening checklist', '#Opening checklist'],
    ['Mail foo\\@bar', 'Mail foo@bar'],
  ])('%s keeps the escaped character', (text, title) => {
    expect(parse(text)).toMatchObject({ title, assigneeId: null, sectionId: null, tokens: [], problems: [] });
  });
});

describe('a later token of a kind replaces an earlier one', () => {
  it.each([
    ['@Mari @Jüri wipe', '@Mari wipe', { assigneeId: 'juri', problems: [] }],
    ['#Opening #Closing mop', '#Opening mop', { sectionId: 'closing' }],
    ['tomorrow fri mop', 'tomorrow mop', { dueOn: '2026-10-30' }],
    ['7:30 19:00 mop', '7:30 mop', { dueTime: '19:00' }],
    ['next fri today mop', 'next fri mop', { dueOn: '2026-10-27' }],
    ['@Xyz @Mari wipe', '@Xyz wipe', { assigneeId: 'mari', problems: [] }],
    ['@Mari @Xyz wipe', '@Mari wipe', { assigneeId: null, problems: [{ kind: 'unknown_person', text: 'Xyz', start: 6, end: 10 }] }],
  ])('%s', (text, title, fields) => {
    const result = parse(text);
    expect(result).toMatchObject({ title, ...fields });
    expect(result.tokens.length).toBeLessThanOrEqual(1);
  });
});

describe('whole lines', () => {
  it('reads every token kind in English', () => {
    const text = 'grinder tomorrow 7:30 @Mari #Before-doors';
    expect(parse(text, { now: '09:00' })).toEqual({
      title: 'grinder', assigneeId: 'mari', sectionId: 'doors', newSectionName: null, dueOn: '2026-10-28', dueTime: '07:30',
      tokens: [
        { kind: 'date', dueOn: '2026-10-28', ...at(text, 'tomorrow') },
        { kind: 'time', dueTime: '07:30', ...at(text, '7:30') },
        { kind: 'person', personId: 'mari', ...at(text, '@Mari') },
        { kind: 'section', sectionId: 'doors', name: 'Before doors', ...at(text, '#Before-doors') },
      ],
      problems: [],
    });
  });

  it('reads every token kind in Estonian, in any order', () => {
    const text = '#köök Puhasta @jüri veskit järgmisel reedel kell 7.30';
    expect(parse(text, { locale: 'et' })).toEqual({
      title: 'Puhasta veskit', assigneeId: 'juri', sectionId: 'kook', newSectionName: null, dueOn: '2026-11-06', dueTime: '07:30',
      tokens: [
        { kind: 'section', sectionId: 'kook', name: 'Köök', ...at(text, '#köök') },
        { kind: 'person', personId: 'juri', ...at(text, '@jüri') },
        { kind: 'date', dueOn: '2026-11-06', ...at(text, 'järgmisel reedel') },
        { kind: 'time', dueTime: '07:30', ...at(text, 'kell 7.30') },
      ],
      problems: [],
    });
  });

  it('leaves a line with no tokens as the title, whitespace collapsed', () => {
    expect(parse('  Restock   oat \t milk ')).toEqual({
      title: 'Restock oat milk', assigneeId: null, sectionId: null, newSectionName: null, dueOn: null, dueTime: null,
      tokens: [], problems: [],
    });
  });

  it('allows an empty title', () => {
    expect(parse('').title).toBe('');
    expect(parse('tomorrow @Mari')).toMatchObject({ title: '', assigneeId: 'mari', dueOn: '2026-10-28' });
  });

  it.each(['@', '#', '\\', '+', '+999w', '99.99.9999', 'next', 'next next fri', '\u0000', '@́', 'constructor', 'toString'])(
    'never throws on %j',
    (text) => {
      expect(() => parse(text)).not.toThrow();
      expect(() => parse(text, { today: 'garbage', now: '' })).not.toThrow();
    },
  );

  it('leaves dates and times as text when today is not a date', () => {
    expect(parse('Mop tomorrow 7:30 @Mari', { today: '2026-02-31' })).toMatchObject({
      title: 'Mop tomorrow 7:30', assigneeId: 'mari', dueOn: null, dueTime: null,
    });
  });
});
