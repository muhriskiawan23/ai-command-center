import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeReminderSchedule, nextReminderOccurrence, parseReminderCommand } from '../src/automations/reminder-schedule.js';
const at=s=>Date.parse(s);
const now=at('2026-12-28T01:00:00Z');
const opts={timezone:'Asia/Jakarta',nowMs:now};
const day=(frequency,time,extra={},timezone='Asia/Jakarta')=>({frequency,time,timezone,...extra});
test('natural Indonesian reminder tomorrow, no colon required',()=>{
 const p=parseReminderCommand('Ingatkan gw besok jam 9 untuk rapat',opts);
 assert.equal(p.kind,'reminder_proposal');assert.equal(p.note,'rapat');assert.equal(p.nextDue,at('2026-12-29T02:00:00Z'));assert.equal(p.requiresConfirmation,true);
});
test('Indonesian monthly and daily reminders use calendar and 24h time',()=>{
 const p=parseReminderCommand('Ingatkan gw bayar internet setiap tanggal 10 jam 7 malam',opts);
 assert.equal(p.note,'bayar internet');assert.equal(p.nextDue,at('2027-01-10T12:00:00Z'));
 assert.equal(parseReminderCommand('Ingatkan aku minum air setiap hari jam 9',opts).nextDue,at('2026-12-28T02:00:00Z'));
});
test('daily natural time period is not silently misinterpreted',()=>{
 assert.equal(parseReminderCommand('Ingatkan gw minum obat setiap malam jam 7',opts).schedule.time,'19:00');
 assert.equal(parseReminderCommand('Ingatkan gw rapat setiap pagi jam 7 malam',opts).kind,'clarify');
});
test('weekly Indonesian and English commands',()=>{
 assert.equal(parseReminderCommand('Ingatkan gue belanja setiap hari Senin jam 10',opts).schedule.weekday,'mon');
 assert.equal(parseReminderCommand('Remind me to call Mom every Sunday at 10am',opts).nextDue,at('2027-01-03T03:00:00Z'));
});
test('specific dates checked against calendar, past rejected',()=>{
 assert.equal(parseReminderCommand('Ingatkan saya tanggal 2027-02-30 jam 9 untuk rapat',opts).reason,'invalid_date');
 assert.equal(parseReminderCommand('Ingatkan saya hari ini jam 7 untuk rapat',opts).reason,'no_future_occurrence');
});
test('clarifies missing, uncertain or invalid time and zone',()=>{
 for(const msg of ['Ingatkan gw beli susu setiap hari','Ingatkan gw bayar internet setiap tanggal 10','Ingatkan gw besok hari ini jam 9','Ingatkan gw besok jam 9 jam 11','Ingatkan gw besok jam 25','Ingatkan gw besok jam 9:99'])assert.equal(parseReminderCommand(msg,opts).kind,'clarify',msg);
 assert.equal(parseReminderCommand('Ingatkan gw besok jam 9 untuk rapat',{nowMs:now}).reason,'invalid_timezone');
});
test('ordinary conversations and nonreminder tasks are not scheduled',()=>{
 for(const msg of ['Apa maksud ingatkan gw besok jam 9?','Buat tugas rapat','Rangkum berita setiap pagi jam 7','"Ingatkan gw besok jam 9 untuk rapat"'])assert.equal(parseReminderCommand(msg,opts),null);
});
test('cron contract validates exact shape and rejects invalid or injected fields',()=>{
 for(const shape of [day('daily','12:99'),day('weekly','12:00',{weekday:'monday'}),day('monthly','12:00',{dayOfMonth:32}),day('once','12:00',{date:'2027-02-29'}),day('daily','12:00',{userId:'other'}),day('daily','12:00',{},'Bogus/Zone')])assert.throws(()=>normalizeReminderSchedule(shape));
});
test('strictly future, avoids replay after exact instant and long downtime',()=>{
 const s=day('daily','09:00');
 assert.equal(nextReminderOccurrence(s,at('2026-12-28T02:00:00Z')),at('2026-12-29T02:00:00Z'));
 assert.equal(nextReminderOccurrence(s,at('2027-02-01T03:00:00Z')),at('2027-02-02T02:00:00Z'));
});
test('monthly day 31 skips February without changing to its last day',()=>{
 assert.equal(nextReminderOccurrence(day('monthly','09:00',{dayOfMonth:31}),at('2027-01-31T03:00:00Z')),at('2027-03-31T02:00:00Z'));
});
test('DST gap is skipped, one-time impossible local clock returns null',()=>{
 const zone='America/New_York', after=at('2027-03-13T12:00:00Z');
 assert.equal(nextReminderOccurrence(day('daily','02:30',{},zone),after),at('2027-03-15T06:30:00Z'));
 assert.equal(nextReminderOccurrence(day('once','02:30',{date:'2027-03-14'},zone),after),null);
});
test('DST fall back chooses earlier occurrence only, never fires twice',()=>{
 const zone='America/New_York', schedule=day('daily','01:30',{},zone);
 assert.equal(nextReminderOccurrence(schedule,at('2027-11-06T12:00:00Z')),at('2027-11-07T05:30:00Z'));
 assert.equal(nextReminderOccurrence(schedule,at('2027-11-07T05:30:00Z')),at('2027-11-08T06:30:00Z'));
});
test('timezone local date rather than server UTC date',()=>{
 const p=parseReminderCommand('Ingatkan gw besok jam 9 untuk rapat',{timezone:'Asia/Jakarta',nowMs:at('2026-12-28T20:00:00Z')});
 assert.equal(p.schedule.date,'2026-12-30');
});

test('bare every week and explicit timezone text require clarification',()=>{
 assert.equal(parseReminderCommand('Ingatkan gw rapat setiap minggu jam 9',opts).reason,'weekday_required');
 assert.equal(parseReminderCommand('Ingatkan gw rapat setiap hari Minggu jam 9',opts).schedule.weekday,'sun');
 assert.equal(parseReminderCommand('Ingatkan gw besok jam 9 WITA untuk rapat',opts).reason,'timezone_confirmation_required');
});
