/* Qantas PaySlip Verifier - core app logic
All data stored locally in the browser (localStorage). No server, no network calls. */

/* ---------------- Storage helpers ---------------- */
const LS_PROFILE = 'qpv_profile_v1';
const LS_SHIFTS = 'qpv_shifts_v1';
const LS_PAYSLIPS = 'qpv_payslips_v1';
const LS_OPEN = 'qpv_open_shift_v1';

function defaultProfile(){
   return {
      level: 'Level 5',
      dept: 'Airport Customer Experience',
      mascot: true,
      standardDailyHours: 7.6,
      rateHistory: [
         { from: '2025-01-01', base: 35.1301, transport: 11.93, tea: 18.36 },
         { from: '2026-07-01', base: 36.1837, transport: 12.32, tea: 19.08 },
         { from: '2026-09-10', base: 36.9256, transport: 12.32, tea: 19.08 }
         ]
   };
}

function loadProfile(){
   const raw = localStorage.getItem(LS_PROFILE);
   return raw ? JSON.parse(raw) : defaultProfile();
}
function saveProfile(p){ localStorage.setItem(LS_PROFILE, JSON.stringify(p)); }

function loadShifts(){
   const raw = localStorage.getItem(LS_SHIFTS);
   return raw ? JSON.parse(raw) : [];
}
function saveShifts(s){ localStorage.setItem(LS_SHIFTS, JSON.stringify(s)); }

function loadPayslips(){
   const raw = localStorage.getItem(LS_PAYSLIPS);
   return raw ? JSON.parse(raw) : [];
}
function savePayslips(p){ localStorage.setItem(LS_PAYSLIPS, JSON.stringify(p)); }

function loadOpenShift(){
   const raw = localStorage.getItem(LS_OPEN);
   return raw ? JSON.parse(raw) : null;
}
function saveOpenShift(o){
   if(o) localStorage.setItem(LS_OPEN, JSON.stringify(o));
   else localStorage.removeItem(LS_OPEN);
}

let profile = loadProfile();
// The 2026-09-15 payslip shows 36.9256 from 2026-09-10. Earlier app versions stored 2026-11-18.
if(!profile.rateHistory.some(r => r.from === '2026-09-10')){
   profile.rateHistory = profile.rateHistory.filter(r => !(r.from === '2026-11-18' && r.base === 36.9256));
   profile.rateHistory.push({ from: '2026-09-10', base: 36.9256, transport: 12.32, tea: 19.08 });
   saveProfile(profile);
}
let shifts = loadShifts();
let payslips = loadPayslips();

function pad(n){ return n.toString().padStart(2,'0'); }
function todayStr(){ const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`; }
function nowTimeStr(){ const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function timeToMinutes(t){ const [h,m] = t.split(':').map(Number); return h*60+m; }
function fmtHrs(h){ return (Math.round(h*100)/100).toFixed(2); }
function fmtMoney(n){ return '$' + (Math.round(n*100)/100).toLocaleString('en-AU',{minimumFractionDigits:2,maximumFractionDigits:2}); }
function dow(dateStr){ return new Date(dateStr+'T00:00:00').getDay(); }
function addDays(dateStr, n){
   const d = new Date(dateStr+'T00:00:00');
   d.setDate(d.getDate()+n);
   return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
}
function toast(msg){
   const t = document.getElementById('toast');
   t.textContent = msg; t.classList.add('show');
   setTimeout(()=>t.classList.remove('show'), 1800);
}
function uid(){ return 's_' + Date.now() + '_' + Math.random().toString(36).slice(2,8); }

function getRateForDate(dateStr){
   const hist = [...profile.rateHistory].sort((a,b)=> a.from < b.from ? -1 : 1);
   let chosen = hist[0];
   for(const h of hist){ if(h.from <= dateStr) chosen = h; }
   return chosen;
}


/* ---------------- Calculation engine ----------------
Rules implemented (ASU EA 13, clauses 26.2 / 41.7 / 41.8.1 / 41.9.1(d) / 44.2 / 44.7 / 53.5.4):
- Weekday time-of-day loading, whole-shift basis, priority 22.5% > 17.5% > 15% > 0%
- Saturday: whole shift at 50% topup
- Sunday / Public Holiday: whole shift at 100% topup
- Christmas Day / Good Friday: 150% topup, overtime at 250%
- Hours beyond standardDailyHours -> O/TIME 200% (full 2x rate line, not also counted as BASIC)
- "DO worked" flag -> entire shift is O/TIME 200% (confirmed on real payslips)
- "48h notice change" flag -> own "NIL 48" line, replaces the time-of-day loading
  (50% confirmed on three real payslips; 100% line name is not confirmed yet)
- Transport allowance: ordinary shift starting or finishing after 19:00 and before 07:00
- Tea allowance: more than 1 OT hour
*/
function decomposeShift(shift){
   const rate = getRateForDate(shift.date);
   const leaveHours = QPVPayRules.paidLeaveHours(shift);
   if(leaveHours > 0){
      const basicPay = leaveHours * rate.base;
      return {
         id: shift.id, date: shift.date, totalHours:leaveHours, normalHours:leaveHours, otHours:0,
         tier:'0', reason:shift.leaveType || 'Paid leave', basicPay, topupPay:0, otPay:0,
         transportCount:0, teaCount:0, transportPay:0, teaPay:0, totalPay:basicPay, rate
      };
   }
   const inMin = timeToMinutes(shift.clockIn);
   let outMin = timeToMinutes(shift.clockOut);
   let overnight = false;
   if(outMin <= inMin){ outMin += 24*60; overnight = true; }
   const breakMin = shift.breakMin || 0;
   const totalHours = Math.max(0, (outMin - inMin - breakMin) / 60);
   const std = profile.standardDailyHours;

const specialDay = QPVPayRules.isChristmasOrGoodFriday(shift.date);
const otMultiplier = specialDay ? 2.5 : 2;
let normalHours = 0, otHours = 0, tier = '0', reason = '';

if(shift.dayOffWorked){
   otHours = totalHours;
   normalHours = 0;
   tier = 'do-ot';
   reason = `DO worked (O/TIME ${otMultiplier * 100}%)`;
} else {
   normalHours = Math.min(totalHours, std);
   otHours = Math.max(0, totalHours - std);

   if(specialDay){
      tier = '150'; reason = 'Christmas Day / Good Friday';
   } else if(shift.scheduleChange){
      tier = shift.scheduleChangePct === 200 ? 'nil100' : 'nil50';
      reason = `<48h notice change (${shift.scheduleChangePct}%)`;
   } else if(shift.publicHoliday || dow(shift.date) === 0){
      tier = '100';
      reason = shift.publicHoliday ? 'Public holiday' : 'Sunday';
   } else if(dow(shift.date) === 6){
      tier = '50';
      reason = 'Saturday';
   } else {
      tier = QPVPayRules.timeOfDayTier({
         clockInMinutes:inMin % 1440, clockOutMinutes:outMin % 1440, overnight, mascot:profile.mascot
      });
      reason = { '22.5':'22.5% night', '17.5':'17.5% early morning', '15':'15% morning/afternoon', '0':'Weekday day shift' }[tier];
   }
}

const tierPct = { '0':0, '15':0.15, '17.5':0.175, '22.5':0.225, '50':0.5, '100':1.0, '150':1.5, 'nil50':0.5, 'nil100':1.0 };
   const basicPay = normalHours * rate.base;
   const topupPay = tier === 'do-ot' ? 0 : normalHours * (tierPct[tier]||0) * rate.base;
   const otPay = otHours * rate.base * otMultiplier;

const inTod = inMin % 1440, outTod = outMin % 1440;
   const transportCount = QPVPayRules.transportAllowanceCount({
      dayOffWorked:shift.dayOffWorked, clockInMinutes:inTod, clockOutMinutes:outTod, overnight
   });
   let teaCount = Math.round(otHours * 60) > 60 ? 1 : 0;
   const transportPay = transportCount * rate.transport;
   const teaPay = teaCount * rate.tea;

const totalPay = basicPay + topupPay + otPay + transportPay + teaPay;

return {
   id: shift.id, date: shift.date, totalHours, normalHours, otHours, otMultiplier, tier, reason,
   basicPay, topupPay, otPay, transportCount, teaCount, transportPay, teaPay, totalPay,
   rate
};
}

function aggregateBasic(fromDate, toDate){
   let hours = 0, pay = 0;
   shifts.filter(s => s.date >= fromDate && s.date <= toDate).forEach(s=>{
      const d = decomposeShift(s);
      hours += d.normalHours;
      pay += d.basicPay;
   });
   return { hours, pay };
}

function aggregatePenalty(fromDate, toDate){
   const tiers = {};
   ['15','17.5','22.5','50','100','150','nil50','nil100'].forEach(t=>{ tiers[t] = {hours:0,pay:0}; });
   let otHours=0, otPay=0, ot250Hours=0, ot250Pay=0, transportCount=0, transportPay=0, teaCount=0, teaPay=0;
   shifts.filter(s => s.date >= fromDate && s.date <= toDate).forEach(s=>{
      const d = decomposeShift(s);
      if(tiers[d.tier]){ tiers[d.tier].hours += d.normalHours; tiers[d.tier].pay += d.topupPay; }
      if(d.otMultiplier === 2.5){ ot250Hours += d.otHours; ot250Pay += d.otPay; }
      else { otHours += d.otHours; otPay += d.otPay; }
      transportCount += d.transportCount; transportPay += d.transportPay;
      teaCount += d.teaCount; teaPay += d.teaPay;
   });
   return { tiers, otHours, otPay, ot250Hours, ot250Pay, transportCount, transportPay, teaCount, teaPay };
}


function showTab(name){
   document.querySelectorAll('main > section').forEach(s=>s.classList.add('hidden'));
   document.getElementById('tab-'+name).classList.remove('hidden');
   document.querySelectorAll('.tabbtn').forEach(b=>b.classList.toggle('active', b.dataset.tab===name));
   if(name==='log') renderLog();
   if(name==='settings') renderSettings();
   if(name==='verify') renderVerifySetup();
}
document.querySelectorAll('.tabbtn').forEach(b=> b.addEventListener('click', ()=> showTab(b.dataset.tab)));

function renderHome(){
   document.getElementById('todayLabel').textContent = new Date().toLocaleDateString('en-AU',{month:'long',day:'numeric',weekday:'short'});
   const open = loadOpenShift();
   const pill = document.getElementById('statusPill');
   const btnIn = document.getElementById('btnClockIn');
   const btnOut = document.getElementById('btnClockOut');
   const info = document.getElementById('openShiftInfo');
   if(open){
      pill.textContent = 'On shift'; pill.className = 'status-pill pill-working';
      btnIn.disabled = true; btnOut.disabled = false;
      document.getElementById('clockInSub').textContent = `Started ${open.date} ${open.clockIn}`;
      document.getElementById('clockOutSub').textContent = '';
      info.classList.remove('hidden');
      info.textContent = `You clocked in at ${open.clockIn} on ${open.date}. Tap Clock Out when you finish.`;
      document.getElementById('qDayOff').checked = !!open.dayOffWorked;
      document.getElementById('qSchedChange').checked = !!open.scheduleChange;
      document.getElementById('qPublicHoliday').checked = !!open.publicHoliday;
      document.getElementById('qSchedPctWrap').classList.toggle('hidden', !open.scheduleChange);
      document.getElementById('qSchedPct').value = open.scheduleChangePct || 150;
   } else {
      pill.textContent = 'Off shift'; pill.className = 'status-pill pill-idle';
      btnIn.disabled = false; btnOut.disabled = true;
      document.getElementById('clockInSub').textContent = '';
      document.getElementById('clockOutSub').textContent = '';
      info.classList.add('hidden');
      document.getElementById('qDayOff').checked = false;
      document.getElementById('qSchedChange').checked = false;
      document.getElementById('qPublicHoliday').checked = false;
      document.getElementById('qSchedPctWrap').classList.add('hidden');
   }
   renderRecentShifts();
}

document.getElementById('btnClockIn').addEventListener('click', ()=>{
   const open = {
      date: todayStr(), clockIn: nowTimeStr(),
      dayOffWorked: document.getElementById('qDayOff').checked,
      scheduleChange: document.getElementById('qSchedChange').checked,
      scheduleChangePct: parseInt(document.getElementById('qSchedPct').value,10),
      publicHoliday: document.getElementById('qPublicHoliday').checked
   };
   saveOpenShift(open);
   toast('Clocked in at ' + open.clockIn);
   renderHome();
});

document.getElementById('btnClockOut').addEventListener('click', ()=>{
   const open = loadOpenShift();
   if(!open) return;
   open.dayOffWorked = document.getElementById('qDayOff').checked || open.dayOffWorked;
   open.scheduleChange = document.getElementById('qSchedChange').checked || open.scheduleChange;
   open.scheduleChangePct = parseInt(document.getElementById('qSchedPct').value,10) || open.scheduleChangePct || 150;
   open.publicHoliday = document.getElementById('qPublicHoliday').checked || open.publicHoliday;
   const shift = {
      id: uid(), date: open.date, clockIn: open.clockIn, clockOut: nowTimeStr(),
      breakMin: 0, dayOffWorked: open.dayOffWorked, scheduleChange: open.scheduleChange,
      scheduleChangePct: open.scheduleChangePct, publicHoliday: open.publicHoliday, note: '', manual: false
   };
   shifts.push(shift); saveShifts(shifts);
   saveOpenShift(null);
   toast('Clocked out. Shift saved');
   renderHome();
});

document.getElementById('qSchedChange').addEventListener('change', (e)=>{
   document.getElementById('qSchedPctWrap').classList.toggle('hidden', !e.target.checked);
});

function tagsForShift(s){
   const tags = [];
   if(s.entryType === 'paid-leave') tags.push([s.leaveType || 'Paid leave','']);
   if(s.dayOffWorked) tags.push(['DO worked','warn']);
   if(s.scheduleChange) tags.push([`<48h notice ${s.scheduleChangePct}%`,'warn']);
   if(s.publicHoliday) tags.push(['Public holiday','ot']);
   if(s.manual) tags.push(['Manual entry','']);
   return tags;
}

function renderRecentShifts(){
   const wrap = document.getElementById('recentShifts');
   const recent = [...shifts].sort((a,b)=> b.date.localeCompare(a.date) || (b.clockIn||'').localeCompare(a.clockIn||'')).slice(0,5);
   if(recent.length===0){ wrap.innerHTML = '<div class="empty">No shifts logged yet. Tap Clock In to get started.</div>'; return; }
   wrap.innerHTML = recent.map(s=>{
      const d = decomposeShift(s);
      const tags = tagsForShift(s).map(([t,c])=>`<span class="tag ${c}">${t}</span>`).join('');
      const otTag = d.otHours>0 ? `<span class="tag ot">OT ${fmtHrs(d.otHours)}h</span>` : '';
      const timeLabel = s.entryType === 'paid-leave' ? `${fmtHrs(d.totalHours)}h paid leave` : `${s.clockIn}–${s.clockOut}`;
      return `<div class="shift-item">
      <div class="top"><span class="date">${s.date}</span><span class="time">${timeLabel}</span></div>
      <div class="time">${fmtHrs(d.totalHours)}h · ${d.reason} · est. ${fmtMoney(d.totalPay)}</div>
      <div class="tags">${tags}${otTag}</div>
      </div>`;
   }).join('');
}


function renderLog(){
   const wrap = document.getElementById('allShifts');
   const sorted = [...shifts].sort((a,b)=> b.date.localeCompare(a.date));
   if(sorted.length===0){ wrap.innerHTML = '<div class="empty">No shifts logged yet.</div>'; return; }
   wrap.innerHTML = sorted.map(s=>{
      const d = decomposeShift(s);
      const tags = tagsForShift(s).map(([t,c])=>`<span class="tag ${c}">${t}</span>`).join('');
      const otTag = d.otHours>0 ? `<span class="tag ot">OT ${fmtHrs(d.otHours)}h</span>` : '';
      return `<div class="shift-item">
      <div class="top"><span class="date">${s.date}</span>
      <span>
      <button class="btn-ghost" data-edit="${s.id}">Edit</button>
      <button class="btn-ghost danger-text" data-del="${s.id}">Delete</button>
      </span>
      </div>
      <div class="time">${s.entryType === 'paid-leave' ? `${fmtHrs(d.totalHours)}h` : `${s.clockIn}–${s.clockOut} · ${fmtHrs(d.totalHours)}h`} · ${d.reason}</div>
      <div class="time">Est. pay ${fmtMoney(d.totalPay)} (base ${fmtMoney(d.basicPay)} + loading ${fmtMoney(d.topupPay)} + OT ${fmtMoney(d.otPay)} + allowances ${fmtMoney(d.transportPay+d.teaPay)})</div>
      <div class="tags">${tags}${otTag}</div>
      </div>`;
   }).join('');
   wrap.querySelectorAll('[data-edit]').forEach(b=> b.addEventListener('click', ()=> openShiftForm(b.dataset.edit)));
   wrap.querySelectorAll('[data-del]').forEach(b=> b.addEventListener('click', ()=>{
      if(confirm('Delete this shift?')){
         shifts = shifts.filter(s=>s.id!==b.dataset.del); saveShifts(shifts); renderLog(); renderHome();
      }
   }));
}

document.getElementById('btnAddManual').addEventListener('click', ()=> openShiftForm(null));

function openShiftForm(id){
   const existing = id ? shifts.find(s=>s.id===id) : null;
   const s = existing || { id: uid(), entryType:'shift', date: todayStr(), clockIn:'06:45', clockOut:'14:15', breakMin:0,
                          dayOffWorked:false, scheduleChange:false, scheduleChangePct:150, publicHoliday:false, note:'', manual:true };
   const wrap = document.getElementById('allShifts');
   const formHtml = `
   <div class="card" id="shiftFormCard" style="border:2px solid var(--red);">
   <h2>${existing ? 'Edit shift' : 'Add shift manually'}</h2>
   <div class="field"><label>Entry type</label><select id="fEntryType"><option value="shift" ${s.entryType!=='paid-leave'?'selected':''}>Worked shift</option><option value="paid-leave" ${s.entryType==='paid-leave'?'selected':''}>Carer Paid Leave</option></select></div>
   <div class="field"><label>Date</label><input type="date" id="fDate" value="${s.date}"></div>
   <div id="fShiftFields" style="${s.entryType==='paid-leave'?'display:none;':''}">
   <div class="row2">
   <div class="field"><label>Clock in</label><input type="time" id="fIn" value="${s.clockIn}"></div>
   <div class="field"><label>Clock out</label><input type="time" id="fOut" value="${s.clockOut}"></div>
   </div>
   <div class="field"><label>Unpaid break (min)</label><input type="number" id="fBreak" value="${s.breakMin||0}"></div>
   <div class="checkrow"><input type="checkbox" id="fDayOff" ${s.dayOffWorked?'checked':''}><label for="fDayOff">DO (day off) worked</label></div>
   <div class="checkrow"><input type="checkbox" id="fSched" ${s.scheduleChange?'checked':''}><label for="fSched">&lt;48h notice change</label></div>
   <div class="field" id="fSchedPctWrap" style="${s.scheduleChange?'':'display:none;'}">
   <label>Penalty</label>
   <select id="fSchedPct"><option value="150" ${s.scheduleChangePct==150?'selected':''}>150%</option><option value="200" ${s.scheduleChangePct==200?'selected':''}>200%</option></select>
   </div>
   <div class="checkrow"><input type="checkbox" id="fPH" ${s.publicHoliday?'checked':''}><label for="fPH">Public holiday</label></div>
   </div>
   <div id="fLeaveFields" style="${s.entryType==='paid-leave'?'':'display:none;'}">
   <div class="field"><label>Paid leave hours</label><input type="number" min="0" step="0.01" id="fLeaveHours" value="${s.leaveHours||profile.standardDailyHours}"></div>
   <p class="note">Paid leave is included in BASIC only. It does not generate shift loading, overtime or allowances.</p>
   </div>
   <div class="row2">
   <button class="btn btn-primary btn-block" id="fSave">Save</button>
   <button class="btn btn-secondary btn-block" id="fCancel">Cancel</button>
   </div>
   </div>`;
   document.getElementById('shiftFormCard')?.remove();
   wrap.insertAdjacentHTML('beforebegin', formHtml);
   document.getElementById('fEntryType').addEventListener('change', e=>{
      const isLeave = e.target.value === 'paid-leave';
      document.getElementById('fShiftFields').style.display = isLeave ? 'none' : '';
      document.getElementById('fLeaveFields').style.display = isLeave ? '' : 'none';
   });
   document.getElementById('fSched').addEventListener('change', e=>{
      document.getElementById('fSchedPctWrap').style.display = e.target.checked ? '' : 'none';
   });
   document.getElementById('fCancel').addEventListener('click', ()=> document.getElementById('shiftFormCard').remove());
   document.getElementById('fSave').addEventListener('click', ()=>{
      const entryType = document.getElementById('fEntryType').value;
      const leaveHours = Math.max(0, parseFloat(document.getElementById('fLeaveHours').value||'0'));
      if(entryType === 'paid-leave' && leaveHours <= 0){ toast('Enter paid leave hours'); return; }
      const newShift = {
         id: s.id,
         entryType,
         date: document.getElementById('fDate').value,
         clockIn: document.getElementById('fIn').value,
         clockOut: document.getElementById('fOut').value,
         breakMin: parseInt(document.getElementById('fBreak').value||'0',10),
         dayOffWorked: document.getElementById('fDayOff').checked,
         scheduleChange: document.getElementById('fSched').checked,
         scheduleChangePct: parseInt(document.getElementById('fSchedPct').value,10),
         publicHoliday: document.getElementById('fPH').checked,
         leaveType: entryType === 'paid-leave' ? 'Carer Paid Leave' : '',
         leaveHours: entryType === 'paid-leave' ? leaveHours : 0,
         note: '', manual: true
      };
      if(existing){ shifts = shifts.map(x=> x.id===s.id ? newShift : x); }
      else { shifts.push(newShift); }
      saveShifts(shifts);
      document.getElementById('shiftFormCard').remove();
      renderLog(); renderHome();
      toast('Saved');
   });
}


function renderSettings(){
   document.getElementById('pLevel').value = profile.level;
   document.getElementById('pDept').value = profile.dept;
   document.getElementById('pMascot').checked = profile.mascot;
   document.getElementById('pStdHours').value = profile.standardDailyHours;
   renderRateHist();
   updateAllowanceNote();
}
['pLevel','pDept','pMascot','pStdHours'].forEach(id=>{
   document.getElementById(id).addEventListener('change', ()=>{
      profile.level = document.getElementById('pLevel').value;
      profile.dept = document.getElementById('pDept').value;
      profile.mascot = document.getElementById('pMascot').checked;
      profile.standardDailyHours = parseFloat(document.getElementById('pStdHours').value)||7.6;
      saveProfile(profile);
      document.getElementById('headerSub').textContent = `${profile.level} · ${profile.dept}`;
      renderHome();
      toast('Profile saved');
   });
});

function renderRateHist(){
   const wrap = document.getElementById('rateHistList');
   const sorted = [...profile.rateHistory].sort((a,b)=> a.from < b.from ? -1:1);
   wrap.innerHTML = sorted.map((h,idx)=>`
   <div class="rate-hist-item">
   <div class="row2">
   <div class="field"><label>Effective from</label><input type="date" data-i="${idx}" data-k="from" value="${h.from}" class="rh-input"></div>
   <div class="field"><label>Base hourly rate</label><input type="number" step="0.0001" data-i="${idx}" data-k="base" value="${h.base}" class="rh-input"></div>
   </div>
   <div class="row2">
   <div class="field"><label>Transport ($/occurrence)</label><input type="number" step="0.01" data-i="${idx}" data-k="transport" value="${h.transport}" class="rh-input"></div>
   <div class="field"><label>Tea ($/occurrence)</label><input type="number" step="0.01" data-i="${idx}" data-k="tea" value="${h.tea}" class="rh-input"></div>
   </div>
   <button class="btn-ghost danger-text" data-delrate="${idx}">Delete this entry</button>
   </div>`).join('');
   wrap.querySelectorAll('.rh-input').forEach(inp=>{
      inp.addEventListener('change', ()=>{
         const sortedArr = [...profile.rateHistory].sort((a,b)=> a.from < b.from ? -1:1);
         const i = parseInt(inp.dataset.i,10), k = inp.dataset.k;
         sortedArr[i][k] = (k==='from') ? inp.value : parseFloat(inp.value);
         profile.rateHistory = sortedArr;
         saveProfile(profile);
         renderHome(); updateAllowanceNote();
         toast('Rate history saved');
      });
   });
   wrap.querySelectorAll('[data-delrate]').forEach(b=>{
      b.addEventListener('click', ()=>{
         const sortedArr = [...profile.rateHistory].sort((a,b)=> a.from < b.from ? -1:1);
         sortedArr.splice(parseInt(b.dataset.delrate,10),1);
         profile.rateHistory = sortedArr.length ? sortedArr : [defaultProfile().rateHistory[0]];
         saveProfile(profile); renderRateHist(); toast('Deleted');
      });
   });
}
document.getElementById('btnAddRate').addEventListener('click', ()=>{
   const last = [...profile.rateHistory].sort((a,b)=> a.from<b.from?-1:1).slice(-1)[0];
   profile.rateHistory.push({ from: todayStr(), base: last.base, transport: last.transport, tea: last.tea });
   saveProfile(profile); renderRateHist(); toast('New entry added. Edit the values');
});
function updateAllowanceNote(){
   const r = getRateForDate(todayStr());
   document.getElementById('allowanceRatesNote').textContent =
      `Rates in effect today (${todayStr()}) — base ${fmtMoney(r.base)}/h, 15% loading ${fmtMoney(r.base*0.15)}, 17.5% loading ${fmtMoney(r.base*0.175)}, 22.5% loading ${fmtMoney(r.base*0.225)}, Saturday (50%) ${fmtMoney(r.base*0.5)}, Sunday/public holiday (100%) ${fmtMoney(r.base*1.0)}, O/TIME 200% ${fmtMoney(r.base*2)}, Transport ${fmtMoney(r.transport)}, Tea ${fmtMoney(r.tea)}.`;
}

document.getElementById('btnExport').addEventListener('click', ()=>{
   const data = { profile, shifts, payslips, exportedAt: new Date().toISOString() };
   const blob = new Blob([JSON.stringify(data,null,2)], {type:'application/json'});
   const url = URL.createObjectURL(blob);
   const a = document.createElement('a');
   a.href = url; a.download = `qpv-backup-${todayStr()}.json`;
   document.body.appendChild(a); a.click(); a.remove();
   URL.revokeObjectURL(url);
});
document.getElementById('btnImport').addEventListener('click', ()=> document.getElementById('fileImport').click());
document.getElementById('fileImport').addEventListener('change', (e)=>{
   const file = e.target.files[0]; if(!file) return;
   const reader = new FileReader();
   reader.onload = ()=>{
      try{
         const data = JSON.parse(reader.result);
         if(data.profile) profile = data.profile;
         if(data.shifts) shifts = data.shifts;
         if(data.payslips) payslips = data.payslips;
         saveProfile(profile); saveShifts(shifts); savePayslips(payslips);
         renderHome(); renderSettings();
         toast('Import complete');
      }catch(err){ alert('There was an error reading the file: '+err.message); }
   };
   reader.readAsText(file);
});


const PAYSLIP_FIELD_DEFS = [
   { key:'basic', label:'BASIC', unit:'hours', pctForRate:1.0 },
   { key:'p15', label:'15% SHIFT', unit:'hours', pctForRate:0.15 },
   { key:'p175', label:'17.5% SHIFT', unit:'hours', pctForRate:0.175 },
   { key:'p225', label:'22.5% SHIFT', unit:'hours', pctForRate:0.225 },
   { key:'p50', label:'50% SHIFT (Saturday)', unit:'hours', pctForRate:0.5 },
   { key:'p100', label:'100% SHIFT (Sunday/PH)', unit:'hours', pctForRate:1.0 },
   { key:'p150', label:'150% SHIFT (Christmas/Good Friday)', unit:'hours', pctForRate:1.5 },
   { key:'nil50', label:'50% NIL 48', unit:'hours', pctForRate:0.5 },
   { key:'nil100', label:'100% NIL 48', unit:'hours', pctForRate:1.0 },
   { key:'ot200', label:'O/TIME 200%', unit:'hours', pctForRate:2.0 },
   { key:'ot250', label:'O/TIME 250% (Christmas/Good Friday)', unit:'hours', pctForRate:2.5 },
   { key:'transport', label:'TRANSPORT', unit:'count', isAllowance:'transport' },
   { key:'tea', label:'TEA', unit:'count', isAllowance:'tea' }
   ];

function renderVerifySetup(){
   if(!document.getElementById('vPeriodEnd').value){
      document.getElementById('vPeriodEnd').value = todayStr();
      syncVerifyRanges();
   }
   renderPayslipFields();
   document.getElementById('compareResult').innerHTML = '';
}
document.getElementById('vPeriodEnd').addEventListener('change', syncVerifyRanges);
['vPayStart','vPayEnd'].forEach(id=> document.getElementById(id).addEventListener('change', ()=>{ window.__lastAppCalc = null; }));
function syncVerifyRanges(){
   window.__lastAppCalc = null;
   const end = document.getElementById('vPeriodEnd').value;
   if(!end) return;
   const range = QPVPayCycle.rangeForPeriodEnd(end);
   document.getElementById('vPayStart').value = range.start;
   document.getElementById('vPayEnd').value = range.end;
}

let otherLineCount = 0;
function renderPayslipFields(){
   const wrap = document.getElementById('payslipFields');
   wrap.innerHTML = PAYSLIP_FIELD_DEFS.map(f=>`
   <div class="row2" style="align-items:end">
   <div class="field"><label>${f.label} (${f.unit})</label>
   <input type="number" step="0.01" id="ps_${f.key}" placeholder="0"></div>
   <div class="field"><label>Amount ($)</label>
   <input type="number" step="0.01" id="psa_${f.key}" placeholder="optional"></div>
   </div>`).join('');
   document.getElementById('otherLines').innerHTML = '';
   otherLineCount = 0;
}
document.getElementById('btnAddOtherLine').addEventListener('click', ()=>{
   const wrap = document.getElementById('otherLines');
   const i = otherLineCount++;
   const div = document.createElement('div');
   div.className = 'row2';
   div.innerHTML = `<div class="field"><label>Item name</label><input type="text" class="other-label" placeholder="e.g. SPEC-PENLTY"></div>
   <div class="field"><label>Amount ($)</label><input type="number" step="0.01" class="other-amount" placeholder="0"></div>`;
   wrap.appendChild(div);
});

function loadScriptOnce(src){
   return new Promise((resolve, reject)=>{
      if(document.querySelector(`script[src="${src}"]`)){ resolve(); return; }
      const s = document.createElement('script');
      s.src = src; s.onload = ()=>resolve(); s.onerror = ()=>reject(new Error('Could not load ' + src));
      document.head.appendChild(s);
   });
}
async function ensurePdfLib(){
   await loadScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js');
   pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
}
const ensureOcrLib = ()=> loadScriptOnce('https://cdn.jsdelivr.net/npm/tesseract.js@5.0.5/dist/tesseract.min.js');

/* The payslip has two columns. Earnings are always in the right-hand one, and reading
   across both columns mixes unrelated numbers, so only the right half is used. */
async function pdfRightColumnText(file){
   const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
   let text = '';
   for(let n = 1; n <= pdf.numPages; n++){
      const page = await pdf.getPage(n);
      const half = page.getViewport({ scale: 1 }).width / 2;
      const items = (await page.getTextContent()).items
         .filter(i => i.str.trim() && i.transform[4] >= half)
         .map(i => ({ x: i.transform[4], y: i.transform[5], str: i.str.trim() }))
         .sort((a,b)=> b.y - a.y);
      const rows = [];
      items.forEach(i=>{
         const row = rows[rows.length - 1];
         if(row && Math.abs(row.y - i.y) < 3) row.items.push(i);
         else rows.push({ y: i.y, items: [i] });
      });
      text += rows.map(r => r.items.sort((a,b)=> a.x - b.x).map(i => i.str).join(' ')).join('\n') + '\n';
   }
   return text;
}
function rightHalf(canvas){
   const x = Math.floor(canvas.width / 2), w = canvas.width - x;
   const scale = Math.max(1, 1600 / w);
   const out = document.createElement('canvas');
   out.width = w * scale; out.height = canvas.height * scale;
   out.getContext('2d').drawImage(canvas, x, 0, w, canvas.height, 0, 0, out.width, out.height);
   return out;
}
const hasPayslipLines = parsed => Object.keys(parsed.result).length > 0;
async function readPayslip(file, setStatus){
   if(file.type === 'application/pdf'){
      setStatus('Reading the PDF...');
      await ensurePdfLib();
      const parsed = parsePayslipText(await pdfRightColumnText(file));
      if(hasPayslipLines(parsed)) return parsed;
   }
   setStatus('Loading scanning engine (first time only)...');
   await ensureOcrLib();
   const canvas = await fileToCanvas(file);
   setStatus('Scanning text — this can take 15–40 seconds...');
   const scan = async c => parsePayslipText((await Tesseract.recognize(c, 'eng')).data.text);
   const parsed = await scan(rightHalf(canvas));
   return hasPayslipLines(parsed) ? parsed : scan(canvas);
}
async function fileToCanvas(file){
   if(file.type === 'application/pdf'){
      const buf = await file.arrayBuffer();
      const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
      const page = await pdf.getPage(1);
      const viewport = page.getViewport({ scale: 2.5 });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width; canvas.height = viewport.height;
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      return canvas;
   }
   const dataUrl = await new Promise((resolve, reject)=>{
      const reader = new FileReader();
      reader.onload = ()=> resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
   });
   const img = await new Promise((resolve, reject)=>{
      const im = new Image();
      im.onload = ()=> resolve(im);
      im.onerror = reject;
      im.src = dataUrl;
   });
   const targetW = Math.max(img.width, 1600);
   const scale = targetW / img.width;
   const canvas = document.createElement('canvas');
   canvas.width = img.width * scale; canvas.height = img.height * scale;
   canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
   return canvas;
}

/* Patterns allow for common OCR misreads, e.g. "OITIME 200%" and "509 SHIFT" for "50% SHIFT". */
const PAYSLIP_CODES = [
   ['basic', /^BASIC/i], ['p175', /^17\.?5.?\s*SHIFT/i], ['p225', /^22\.?5.?\s*SHIFT/i], ['p150', /^150.?\s*SHIFT/i],
   ['p15', /^15.?\s*SHIFT/i], ['p100', /^100.?\s*SHIFT/i], ['p50', /^50.?\s*SHIFT/i],
   ['nil100', /^100.?\s*NIL/i], ['nil50', /^50.?\s*NIL/i],
   ['ot200', /^[O0].{0,2}TIME\s*200/i], ['ot250', /^[O0].{0,2}TIME\s*250/i],
   ['transport', /^TRANSPORT/i], ['tea', /^TEA\b/i]
];
const round2 = n => Math.round(n * 100) / 100;

function parsePayslipRow(raw){
   const line = raw.replace(/(\s\d+)(\d{2})\s*$/, '$1.$2'); // OCR dropped the decimal point in the amount
   const dates = [...line.matchAll(/(\d\d)-(\d\d)-(\d\d)(?!\d)/g)].map(m => `20${m[3]}-${m[2]}-${m[1]}`);
   const numbers = [...line.matchAll(/(?:^|\s)(-?(?:\d[\d,]*)?\.\d+)(?=\s*([YH])?)/g)]
      .filter(m => !m[2]).map(m => m[1].replace(/,/g,''));
   const money = numbers.filter(n => /\.\d\d$/.test(n)).map(Number);
   const rateText = numbers.find(n => /\.\d{4}$/.test(n));
   if(money.length === 0) return null;
   const label = line.split(/\s+(?:\d\d-\d\d-\d\d|BACKPAY|-?[\d,]*\.\d)/)[0].trim().slice(0, 30);
   if(!/[A-Za-z]/.test(label)) return null;
   const amount = money[money.length - 1];
   // Penalty rows show a 4-decimal rate, so amount / rate recovers hours that OCR misread.
   const hours = rateText ? round2(amount / Number(rateText)) : (money.length > 1 ? money[money.length - 2] : 0);
   const code = PAYSLIP_CODES.find(([, re]) => re.test(label));
   return { key: code && code[0], label, dates, hours, amount, backpay: /BACKPAY/i.test(line) };
}

function parsePayslipText(text){
   const lines = text.split('\n').map(l=>l.trim()).filter(Boolean);
   const rows = [];
   for(const line of lines){
      if(rows.length && /SUPER.?COMP|Less Deductions|COF SUPER/i.test(line)) break; // end of Earnings
      const row = parsePayslipRow(line);
      if(row && (rows.length || row.key === 'basic')) rows.push(row); // Earnings start at the first BASIC row
   }
   const periodEnd = rows.filter(r => r.key === 'basic').flatMap(r => r.dates).sort().pop() || null;
   const start = periodEnd && QPVPayCycle.rangeForPeriodEnd(periodEnd).start;
   const result = {}, amounts = {}, otherLines = [];
   rows.forEach(r=>{
      const adjustment = r.backpay || (start && r.dates[0] && r.dates[0] < start);
      if(!r.key || adjustment){
         otherLines.push({ label: r.label + (adjustment ? ' (earlier period)' : ''), amount: r.amount });
         return;
      }
      result[r.key] = round2((result[r.key] || 0) + r.hours);
      amounts[r.key] = round2((amounts[r.key] || 0) + r.amount);
   });
   return { result, amounts, otherLines, periodEnd };
}

document.getElementById('fPayslipScan').addEventListener('change', async (e)=>{
   const file = e.target.files[0];
   if(!file) return;
   const statusEl = document.getElementById('scanStatus');
   try{
      const parsed = await readPayslip(file, msg => { statusEl.textContent = msg; });
      renderPayslipFields();
      if(parsed.periodEnd){
         document.getElementById('vPeriodEnd').value = parsed.periodEnd;
         syncVerifyRanges();
      }
      let filledCount = 0;
      Object.keys(parsed.result).forEach(k=>{
         document.getElementById('ps_' + k).value = parsed.result[k];
         document.getElementById('psa_' + k).value = parsed.amounts[k];
         filledCount++;
      });
      parsed.otherLines.forEach(o=>{
         document.getElementById('btnAddOtherLine').click();
         const rows = document.querySelectorAll('#otherLines .row2');
         const last = rows[rows.length - 1];
         last.querySelector('.other-label').value = o.label;
         last.querySelector('.other-amount').value = o.amount;
      });
      if(filledCount === 0 && parsed.otherLines.length === 0){
         statusEl.innerHTML = '⚠️ Could not confidently read any line items from this file. Please enter the numbers manually below.';
      } else {
         statusEl.innerHTML = `✅ Filled in ${filledCount} line item(s) and ${parsed.otherLines.length} other item(s)${parsed.periodEnd ? ` for the period ending ${parsed.periodEnd}` : ''}. ` +
            `<b>Please check every number against your real payslip before comparing.</b>`;
      }
      document.getElementById('payslipFields').scrollIntoView({ behavior:'smooth' });
   }catch(err){
      statusEl.textContent = 'Scan failed (' + err.message + '). Please enter the numbers manually below.';
   }
});


function calcApp(){
   const payStart = document.getElementById('vPayStart').value;
   const payEnd = document.getElementById('vPayEnd').value;
   if(!payStart||!payEnd){ toast('Please fill in the pay date range'); return null; }
   return { basicAgg: aggregateBasic(payStart, payEnd), penAgg: aggregatePenalty(payStart, payEnd) };
}

document.getElementById('btnCalcApp').addEventListener('click', ()=>{
   window.__lastAppCalc = calcApp();
   if(!window.__lastAppCalc) return;
   toast('App calculation done. Enter your payslip numbers below, then tap Compare');
   document.getElementById('payslipInputCard').scrollIntoView({behavior:'smooth'});
});

/* Compares one line. The real payslip amount is used when given; otherwise it is estimated from the
   hours at `rate`. With a real amount, a dollar gap the hours do not explain is flagged too. */
function compareLine(f, app, hoursText, amountText, rate){
   const hours = parseFloat(hoursText) || 0;
   const unitRate = f.isAllowance ? rate[f.isAllowance] : rate.base * f.pctForRate;
   const hasAmount = amountText !== '' && Number.isFinite(Number(amountText));
   const pay = hasAmount ? Number(amountText) : hours * unitRate;
   const hoursGap = Math.abs(app.hours - hours);
   const isDiff = hoursGap > 0.15 || (hasAmount && Math.abs(app.pay - pay) > 1 + hoursGap * unitRate);
   return { hours, pay, isEstimate: !hasAmount && hours > 0, isDiff };
}

document.getElementById('btnCompare').addEventListener('click', ()=>{
   const calc = window.__lastAppCalc || calcApp();
   if(!calc) return;
   const { basicAgg, penAgg } = calc;
   const t = penAgg.tiers;
   const rate = getRateForDate(document.getElementById('vPayEnd').value);
   const app = {
      basic: basicAgg, p15: t['15'], p175: t['17.5'], p225: t['22.5'], p50: t['50'], p100: t['100'],
      p150: t['150'], nil50: t.nil50, nil100: t.nil100,
      ot200: { hours: penAgg.otHours, pay: penAgg.otPay },
      ot250: { hours: penAgg.ot250Hours, pay: penAgg.ot250Pay },
      transport: { hours: penAgg.transportCount, pay: penAgg.transportPay },
      tea: { hours: penAgg.teaCount, pay: penAgg.teaPay }
   };

   let rows = '', totalAppPay = 0, totalPayslipPay = 0, anyDiff = false, anyEstimate = false;
   PAYSLIP_FIELD_DEFS.forEach(f=>{
      const a = app[f.key];
      const ps = compareLine(f, a, document.getElementById('ps_'+f.key).value, document.getElementById('psa_'+f.key).value, rate);
      totalAppPay += a.pay; totalPayslipPay += ps.pay;
      anyDiff = anyDiff || ps.isDiff;
      anyEstimate = anyEstimate || ps.isEstimate;
      rows += `<tr class="${ps.isDiff?'diff':'ok'}">
      <td>${f.label}</td>
      <td>${fmtHrs(a.hours)}</td>
      <td>${fmtHrs(ps.hours)}</td>
      <td>${fmtMoney(a.pay)}</td>
      <td>${fmtMoney(ps.pay)}${ps.isEstimate?' *':''}</td>
      <td>${ps.isDiff ? (a.pay>ps.pay?'−':'+')+fmtMoney(Math.abs(a.pay-ps.pay)) : '✓'}</td>
      </tr>`;
   });

   let otherTotal = 0;
   document.querySelectorAll('#otherLines .row2').forEach(row=>{
      otherTotal += parseFloat(row.querySelector('.other-amount').value||'0');
   });
   totalPayslipPay += otherTotal;

   rows += `<tr class="totalrow"><td>Total</td><td></td><td></td><td>${fmtMoney(totalAppPay)}</td><td>${fmtMoney(totalPayslipPay)}</td><td>${fmtMoney(totalPayslipPay-totalAppPay)}</td></tr>`;

   document.getElementById('compareResult').innerHTML = `
   <table class="calc">
   <thead><tr><th>Item</th><th>App (hrs/count)</th><th>Payslip</th><th>App est. $</th><th>Payslip $</th><th>Diff</th></tr></thead>
   <tbody>${rows}</tbody>
   </table>
   ${anyEstimate ? '<p class="note">* No payslip amount entered, so this is estimated from the hours at the rate on the last day of the pay window. It can be wrong if your rate changed during the period.</p>' : ''}
   <p class="note">The "Other items" total (SPEC-PENLTY etc.) of ${fmtMoney(otherTotal)} is reference-only and added to the payslip total, but is not auto-verified.</p>
   ${anyDiff ? '<p class="note danger-text">⚠️ Rows highlighted in red differ by more than 0.15 hours, or by a dollar amount the hours do not explain. Double-check your actual roster/shift log for those items.</p>' : '<p class="note" style="color:var(--green)">✅ App calculations and your payslip mostly line up for this range.</p>'}
   `;
});

document.getElementById('headerSub').textContent = `${profile.level} · ${profile.dept}`;
renderHome();

if('serviceWorker' in navigator){
   window.addEventListener('load', ()=>{
      navigator.serviceWorker.register('sw.js').catch(()=>{});
   });
}
