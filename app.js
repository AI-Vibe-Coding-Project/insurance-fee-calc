// ==================== 1. Mock Auth (메모리 기반 사용자 관리) ====================
const users = [
  { id: 'test', pw: 'tjdrhd100!', name: '테스트 설계사' },
];

let currentUser = null;
let commissionChart = null;
let latestSimulation = null;

const TAX_RATE = 0.033; // 3.3% 프리랜서 사업소득세
const GOOGLE_SHEET_WEBHOOK_URL = 'https://script.google.com/macros/s/AKfycbzVPhW2WRrsjYVIT_T19iC9BCjxplf_djUc7F-z7c1KmzzFX9el5N_UUtfoMnouoWAjbQ/exec';

async function logAccessToGoogleSheet(eventType, userId = '') {
  try {
    let ipInfo = { ip: '', city: '', region: '', country: '' };
    try {
      const res = await fetch('https://ipwho.is/');
      if (res.ok) {
        const data = await res.json();
        ipInfo = {
          ip: data.ip || '',
          city: data.city || '',
          region: data.region || '',
          country: data.country || '',
        };
      }
    } catch (_) {
      // 사내망 등에서 외부 IP 조회 차단 시 빈 값으로 로깅 진행
    }

    await fetch(GOOGLE_SHEET_WEBHOOK_URL, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventType,
        userId,
        ip: ipInfo.ip,
        city: ipInfo.city,
        region: ipInfo.region,
        country: ipInfo.country,
        userAgent: navigator.userAgent,
        timestamp: new Date().toISOString(),
      }),
    });
  } catch (_) {
    // 로깅 실패가 앱 동작에 영향을 주지 않도록 무시
  }
}

// ==================== 2. 환수율 테이블 (규정집 기준) ====================
// 1. 성과수수료 환수율 (정착지원비 240% + 성과 60% 대상)
const PERF_CLAWBACK_RATES = {
  2: 1.00, 3: 0.95, 4: 0.90, 5: 0.85, 6: 0.80, 7: 0.75,
  8: 0.70, 9: 0.65, 10: 0.60, 11: 0.50, 12: 0.45, 13: 0.40,
  14: 0.35, 15: 0.30,
}; // 16회 이상: 0%

// 2. 비례수수료 환수율 (선지급 198% 대상 - 무경력/기존 RC)
const PROP_CLAWBACK_198 = {
  2: 1.98, 3: 1.76, 4: 1.54, 5: 1.32, 6: 1.10,
  7: 0.88, 8: 0.66, 9: 0.44, 10: 0.22,
}; // 11회 이상: 0%

// 2-1. 비례수수료 환수율 (선지급 242% 대상 - 유경력 신인 RC)
const PROP_CLAWBACK_242 = {
  2: 2.42, 3: 2.20, 4: 1.98, 5: 1.76, 6: 1.54, 7: 1.32,
  8: 1.10, 9: 0.88, 10: 0.66, 11: 0.44, 12: 0.22,
}; // 13회 이상: 0%

// 3. 2년차 활동지원비 환수율 (425% 대상)
const YEAR2_CLAWBACK_RATES = {
  13: 1.00, 14: 0.95, 15: 0.90, 16: 0.80, 17: 0.70, 18: 0.60,
  19: 0.55, 20: 0.50, 21: 0.40, 22: 0.30, 23: 0.20, 24: 0.10,
}; // 25회 이상: 0%

// 4. 시책금 환수율
const INCENTIVE_CLAWBACK_RATES = {
  1: 1.00, 2: 1.00, 3: 0.80, 4: 0.60, 5: 0.45, 6: 0.30, 7: 0.15, 8: 0.05,
}; // 9회 이상: 0%

// ==================== 유틸리티 함수 ====================
const formatKRW = (amount) => `${Math.round(amount).toLocaleString('ko-KR')}원`;
const truncate1000 = (amount) => Math.floor(amount / 1000) * 1000;
const applyAfterTax = (amount) => Math.round(amount * (1 - TAX_RATE));

const parseNumericInput = (id) => {
  const raw = document.getElementById(id).value || '';
  return Number(raw.replace(/,/g, '')) || 0;
};

function bindNumericCommaInputs() {
  const ids = ['monthly-premium', 'bojang-point', 'incentive-amount'];
  ids.forEach((id) => {
    const input = document.getElementById(id);
    if (!input) return;

    let justFocused = false;

    input.addEventListener('focus', (e) => {
      justFocused = true;
      const el = e.target;
      el.select();
      if (el.setSelectionRange) {
        el.setSelectionRange(0, el.value.length);
      }
    });

    input.addEventListener('mouseup', (e) => {
      if (justFocused) {
        e.preventDefault();
        justFocused = false;
      }
    });

    input.addEventListener('input', (e) => {
      const el = e.target;
      const cursorPos = el.selectionStart ?? el.value.length;
      const digitsBeforeCursor = el.value.slice(0, cursorPos).replace(/[^0-9]/g, '').length;

      const rawDigits = el.value.replace(/[^0-9]/g, '');
      if (rawDigits === '') {
        el.value = '';
        return;
      }

      const formatted = Number(rawDigits).toLocaleString('ko-KR');
      el.value = formatted;

      // 커서 위치를 기존 숫자 개수 직후로 복원 (백스페이스/중간 수정 시 자연스러운 이동)
      let newCursor = 0;
      let seenDigits = 0;
      while (newCursor < formatted.length && seenDigits < digitsBeforeCursor) {
        if (/[0-9]/.test(formatted[newCursor])) {
          seenDigits++;
        }
        newCursor++;
      }
      el.setSelectionRange(newCursor, newCursor);
    });
  });
}
// ==================== 초기화 ====================
document.addEventListener('DOMContentLoaded', () => {
  initSelectOptions();
  bindNumericCommaInputs();
  bindAuthEvents();
  bindCalculatorEvents();
  logAccessToGoogleSheet('page_load');
});

function initSelectOptions() {
  syncAgentMonthOptions();

  const cancelSelect = document.getElementById('cancel-month-select');
  for (let m = 2; m <= 25; m++) {
    const opt = document.createElement('option');
    opt.value = String(m);
    opt.textContent = m === 25 ? '25회차 이상' : `${m}회차`;
    cancelSelect.appendChild(opt);
  }
}

function syncAgentMonthOptions() {
  const agentType = document.getElementById('agent-type').value;
  const agentMonthSelect = document.getElementById('agent-month');
  const prevValue = Number(agentMonthSelect.value) || 1;

  agentMonthSelect.innerHTML = '';

  if (agentType === 'existing') {
    const opt = document.createElement('option');
    opt.value = '13';
    opt.textContent = '13차월 이상';
    agentMonthSelect.appendChild(opt);
    agentMonthSelect.disabled = true;
    agentMonthSelect.classList.add('bg-slate-100', 'text-slate-500', 'cursor-not-allowed');
  } else {
    for (let m = 1; m <= 12; m++) {
      const opt = document.createElement('option');
      opt.value = String(m);
      opt.textContent = `${m}차월`;
      agentMonthSelect.appendChild(opt);
    }
    agentMonthSelect.disabled = false;
    agentMonthSelect.classList.remove('bg-slate-100', 'text-slate-500', 'cursor-not-allowed');
    agentMonthSelect.value = String(prevValue >= 1 && prevValue <= 12 ? prevValue : 1);
  }
}

// ==================== 인증 이벤트 ====================
function bindAuthEvents() {
  const loginForm = document.getElementById('login-form');
  const loginError = document.getElementById('login-error');
  const registerModal = document.getElementById('register-modal');
  const registerForm = document.getElementById('register-form');
  const registerMsg = document.getElementById('register-msg');

  loginForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('login-id').value.trim();
    const pw = document.getElementById('login-pw').value;

    const found = users.find((u) => u.id === id && u.pw === pw);
    if (!found) {
      loginError.textContent = '아이디 또는 비밀번호가 일치하지 않습니다.';
      loginError.classList.remove('hidden');
      return;
    }

    loginError.classList.add('hidden');
    currentUser = found;
    logAccessToGoogleSheet('login_success', found.id);
    document.getElementById('current-user-name').textContent = found.name;
    document.getElementById('auth-view').classList.add('hidden');
    document.getElementById('dashboard-view').classList.remove('hidden');
    document.getElementById('empty-state').classList.remove('hidden');
    document.getElementById('results-container').classList.add('hidden');
    latestSimulation = null;
  });

  document.getElementById('logout-btn').addEventListener('click', () => {
    currentUser = null;
    document.getElementById('login-pw').value = '';
    document.getElementById('dashboard-view').classList.add('hidden');
    document.getElementById('auth-view').classList.remove('hidden');
  });

  const openModal = () => {
    registerMsg.classList.add('hidden');
    registerForm.reset();
    registerModal.classList.remove('hidden');
  };
  const closeModal = () => registerModal.classList.add('hidden');

  document.getElementById('open-register-modal-btn')?.addEventListener('click', openModal);
  document.getElementById('close-register-modal-btn').addEventListener('click', closeModal);
  document.getElementById('cancel-register-btn').addEventListener('click', closeModal);

  registerForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('reg-id').value.trim();
    const pw = document.getElementById('reg-pw').value;
    const name = document.getElementById('reg-name').value.trim();

    if (users.some((u) => u.id === id)) {
      registerMsg.textContent = '이미 존재하는 아이디입니다.';
      registerMsg.className = 'text-xs rounded-lg px-3 py-2 bg-red-50 text-red-600 border border-red-200';
      return;
    }

    users.push({ id, pw, name });
    registerMsg.textContent = `'${name}' 계정이 등록되었습니다. 로그인해주세요.`;
    registerMsg.className = 'text-xs rounded-lg px-3 py-2 bg-emerald-50 text-emerald-700 border border-emerald-200';
    setTimeout(closeModal, 900);
  });
}

function getYear2SupportRate(agentType, agentMonth) {
  if (agentType === 'existing' || agentMonth >= 13) return 0;
  if (agentMonth <= 4) return 4.25;
  if (agentMonth <= 8) return 3.0;
  return 1.5; // 9~12차월
}

function getExistingHighPerfRate(bojangPoint) {
  if (bojangPoint >= 6000000) return 0.90;
  if (bojangPoint >= 5000000) return 0.70;
  if (bojangPoint >= 4000000) return 0.50;
  if (bojangPoint >= 3000000) return 0.40;
  if (bojangPoint >= 2500000) return 0.35;
  if (bojangPoint >= 2000000) return 0.30;
  if (bojangPoint >= 1500000) return 0.25;
  if (bojangPoint >= 1200000) return 0.20;
  if (bojangPoint >= 1000000) return 0.15;
  if (bojangPoint >= 800000) return 0.10;
  if (bojangPoint >= 600000) return 0.05;
  return 0;
}

function getNewExpLongTermRate(month) {
  if (month === 13) return 1.25;
  if (month === 14 || month === 15) return 0.50;
  if (month === 16 || month === 17) return 0.75;
  if (month === 18 || month === 19) return 1.00;
  if (month === 20 || month === 21) return 1.25;
  return 0;
}

function updateAgentTypeNote() {
  const agentType = document.getElementById('agent-type').value;
  const agentMonth = Number(document.getElementById('agent-month').value) || 1;
  const noteEl = document.getElementById('agent-type-note');

  if (agentType === 'existing') {
    noteEl.textContent = '기존 RC (13차월 이상): 정착지원비 없음 · 당월 보장신수정P 구간별 고성과 인센티브(0~90%) + 비례 선지급 220% · 2년차 지원비 없음.';
    return;
  }

  if (agentType === 'new_exp') {
    noteEl.textContent = `유경력 신인 RC (${agentMonth}차월): 정착지원비 없음 · 신계약성과 80% + 비례 선지급 264%(2~12회 포함) · 13~21회차 2년차 장기성과 인센티브 적용.`;
    return;
  }

  const rate = getYear2SupportRate(agentType, agentMonth);
  const arrivalMonth = agentMonth + 12;
  noteEl.textContent = `무경력 신인 RC (${agentMonth}차월 체결 → 13회차 도래 시 ${arrivalMonth}차월): 정착지원비 240% + 성과 60% + 비례 선지급 220% · 2년차 활동지원비 ${Math.round(rate * 100)}% 적용.`;
}

// ==================== 계산기 & 시뮬레이터 이벤트 ====================
function bindCalculatorEvents() {
  document.getElementById('calc-form').addEventListener('submit', (e) => {
    e.preventDefault();
    runSimulation();
  });

  document.getElementById('agent-type').addEventListener('change', () => {
    syncAgentMonthOptions();
    updateAgentTypeNote();
    if (latestSimulation) runSimulation();
  });

  document.getElementById('agent-month').addEventListener('change', () => {
    updateAgentTypeNote();
    if (latestSimulation) runSimulation();
  });

  updateAgentTypeNote();

  const slider = document.getElementById('cancel-month-slider');
  const select = document.getElementById('cancel-month-select');
  const selfPayCheckbox = document.getElementById('self-pay-checkbox');

  slider.addEventListener('input', () => {
    select.value = slider.value;
    updateClawbackView();
  });

  select.addEventListener('change', () => {
    slider.value = select.value;
    updateClawbackView();
  });

  selfPayCheckbox.addEventListener('change', updateClawbackView);
}

// ==================== 핵심 수수료 계산 로직 ====================
function calculateCommissionTimeline(params) {
  const { monthlyPremium, bojangPoint, incentiveAmount, agentType, agentMonth } = params;

  const propMonthly22 = Math.round(bojangPoint * 0.22);
  const incentive = Math.round(incentiveAmount);

  let settlementSupport = 0;
  let newContractPerf = 0;
  let propAdvance = 0;
  let year2Support13th = 0;

  if (agentType === 'new_non_exp') {
    settlementSupport = Math.min(5000000, truncate1000(bojangPoint * 2.4)); // 240%, 월 500만 한도, 천원 미만 절사
    newContractPerf = truncate1000(bojangPoint * 0.6); // 60%, 천원 미만 절사
    propAdvance = Math.round(bojangPoint * 2.2); // 220% (1회 22% + 2~10회 198%)
    year2Support13th = Math.round(monthlyPremium * getYear2SupportRate(agentType, agentMonth));
  } else if (agentType === 'new_exp') {
    settlementSupport = 0;
    newContractPerf = truncate1000(bojangPoint * 0.8); // 80%
    propAdvance = Math.round(bojangPoint * 2.64); // 264% (1회 22% + 2~12회 242%)
  } else {
    // existing (기존 RC)
    settlementSupport = 0;
    newContractPerf = truncate1000(bojangPoint * getExistingHighPerfRate(bojangPoint)); // 고성과 인센티브
    propAdvance = Math.round(bojangPoint * 2.2); // 220% (1회 22% + 2~10회 198%)
  }

  const timeline = [];
  let cumulativePreTax = 0;

  for (let month = 1; month <= 24; month++) {
    let settle = 0;
    let perf = 0;
    let prop = 0;
    let year2 = 0;
    let inc = 0;

    if (month === 1) {
      settle = settlementSupport;
      perf = newContractPerf;
      prop = propAdvance;
      inc = incentive;
    } else if (agentType === 'new_exp') {
      // 유경력: 2~12회 0원, 13~15회 매월 22%, 13~21회 2년차 장기성과 인센티브
      if (month >= 13 && month <= 15) {
        prop = propMonthly22;
      }
      year2 = Math.round(monthlyPremium * getNewExpLongTermRate(month));
    } else {
      // 무경력 / 기존 RC: 2~10회 0원, 11~15회 매월 22%
      if (month >= 11 && month <= 15) {
        prop = propMonthly22;
      }
      if (agentType === 'new_non_exp' && month === 13) {
        year2 = year2Support13th;
      }
    }

    const monthlyPreTax = settle + perf + prop + year2 + inc;
    const monthlyAfterTax = applyAfterTax(monthlyPreTax);
    cumulativePreTax += monthlyPreTax;
    const cumulativeAfterTax = applyAfterTax(cumulativePreTax);

    timeline.push({
      month,
      settle,
      perf,
      prop,
      year2,
      inc,
      monthlyPreTax,
      monthlyAfterTax,
      cumulativePreTax,
      cumulativeAfterTax,
    });
  }

  return {
    timeline,
    baseComponents: {
      agentType,
      settlementSupport,
      newContractPerf,
      propAdvance,
      year2Support: year2Support13th,
      incentive,
      bojangPoint,
      monthlyPremium,
    },
  };
}

function runSimulation() {
  const agentType = document.getElementById('agent-type').value;
  const agentMonth = Number(document.getElementById('agent-month').value) || 1;
  const monthlyPremium = parseNumericInput('monthly-premium');
  const bojangPoint = parseNumericInput('bojang-point');
  const incentiveAmount = parseNumericInput('incentive-amount');

  latestSimulation = calculateCommissionTimeline({
    monthlyPremium,
    bojangPoint,
    incentiveAmount,
    agentType,
    agentMonth,
  });

  document.getElementById('empty-state').classList.add('hidden');
  const resultsEl = document.getElementById('results-container');
  resultsEl.classList.remove('hidden', 'animate-fade-slide');
  void resultsEl.offsetWidth; // reflow for animation replay
  resultsEl.classList.add('animate-fade-slide');

  const lastRow = latestSimulation.timeline[latestSimulation.timeline.length - 1];
  document.getElementById('summary-24m-pretax').textContent = formatKRW(lastRow.cumulativePreTax);
  document.getElementById('summary-24m-aftertax').textContent = formatKRW(lastRow.cumulativeAfterTax);

  renderTimelineTable(latestSimulation.timeline);
  renderCommissionChart(latestSimulation.timeline);
  updateClawbackView();
}

// ==================== 중도 해지 환수 시뮬레이터 업데이트 ====================
function updateClawbackView() {
  if (!latestSimulation) return;

  const cancelMonth = Number(document.getElementById('cancel-month-slider').value);
  const badgeText = cancelMonth >= 25 ? '25회차 이상' : `${cancelMonth}회차`;
  document.getElementById('cancel-month-badge').textContent = badgeText;

  const { timeline, baseComponents } = latestSimulation;

  // 해지 전까지 지급받은 누적 총액 (A): 1회차 ~ 해지 직전 회차(또는 해지회차 포함 여부: 규정상 N회차 해지 시점까지 지급된 누적액)
  // 24개월 타임라인 범위 내 해당 회차의 누적지급액 참조 (25회차 이상은 24회차 누적과 동일)
  const paidRow = timeline[Math.min(cancelMonth, 24) - 1];
  const totalPaidPreTax = paidRow.cumulativePreTax;

  // 항목별 환수액 계산
  // 1. 성과수수료 환수 (무경력: 정착+성과, 유경력: 신계약성과 80%, 기존: 고성과 인센티브)
  const perfRate = PERF_CLAWBACK_RATES[cancelMonth] ?? 0;
  const perfClawback = Math.round((baseComponents.settlementSupport + baseComponents.newContractPerf) * perfRate);

  // 2. 비례수수료 환수 (유경력: 242% 선지급분 2~12회, 무경력/기존: 198% 선지급분 2~10회)
  const propTable = baseComponents.agentType === 'new_exp' ? PROP_CLAWBACK_242 : PROP_CLAWBACK_198;
  const propRate = propTable[cancelMonth] ?? 0;
  const propClawback = Math.round(baseComponents.bojangPoint * propRate);

  // 3. 2년차 활동지원비 환수 (무경력 신인 RC 13회차 이상일 때만 적용)
  const year2Rate = YEAR2_CLAWBACK_RATES[cancelMonth] ?? 0;
  const year2Clawback =
    baseComponents.agentType === 'new_non_exp' && cancelMonth >= 13
      ? Math.round(baseComponents.year2Support * year2Rate)
      : 0;

  // 4. 시책금 환수
  const incRate = INCENTIVE_CLAWBACK_RATES[cancelMonth] ?? 0;
  const incClawback = Math.round(baseComponents.incentive * incRate);

  const totalClawback = perfClawback + propClawback + year2Clawback + incClawback;
  const netPreTax = totalPaidPreTax - totalClawback;
  const netAfterTax = applyAfterTax(netPreTax);

  // 카드 업데이트
  document.getElementById('card-total-paid').textContent = formatKRW(totalPaidPreTax);
  document.getElementById('card-total-clawback').textContent = formatKRW(totalClawback);
  document.getElementById('cb-perf').textContent = formatKRW(perfClawback);
  document.getElementById('cb-prop').textContent = formatKRW(propClawback);
  document.getElementById('cb-year2').textContent = formatKRW(year2Clawback);
  document.getElementById('cb-inc').textContent = formatKRW(incClawback);

  const netPreEl = document.getElementById('card-net-pretax');
  netPreEl.textContent = formatKRW(netPreTax);
  netPreEl.className = `text-xl sm:text-2xl font-extrabold mt-1.5 ${netPreTax < 0 ? 'text-red-600' : 'text-slate-800'}`;

  const netAfterEl = document.getElementById('card-net-aftertax');
  netAfterEl.textContent = formatKRW(netAfterTax);
  netAfterEl.className = `text-xl sm:text-2xl font-extrabold mt-1.5 ${netAfterTax < 0 ? 'text-red-600' : 'text-blue-700'}`;

  // 보너스: 설계사 보험료 대납 반영
  const selfPayChecked = document.getElementById('self-pay-checkbox').checked;
  const selfPayPanel = document.getElementById('self-pay-panel');

  if (selfPayChecked) {
    selfPayPanel.classList.remove('hidden');
    const selfPayCost = baseComponents.monthlyPremium * cancelMonth;
    const finalNet = netAfterTax - selfPayCost;

    document.getElementById('self-pay-cost').textContent = formatKRW(selfPayCost);
    document.getElementById('self-pay-monthly').textContent = formatKRW(baseComponents.monthlyPremium);
    document.getElementById('self-pay-months').textContent = String(cancelMonth);

    const selfPayNetEl = document.getElementById('self-pay-net');
    selfPayNetEl.textContent = formatKRW(finalNet);
    selfPayNetEl.className = `text-lg font-extrabold ${finalNet >= 0 ? 'text-emerald-600' : 'text-red-600'}`;

    const badgeEl = document.getElementById('self-pay-badge');
    if (finalNet >= 0) {
      badgeEl.textContent = '+이득 (BEP 달성)';
      badgeEl.className = 'px-3 py-1.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200';
    } else {
      badgeEl.textContent = '-손해 (BEP 미달)';
      badgeEl.className = 'px-3 py-1.5 rounded-full text-xs font-bold bg-red-100 text-red-700 border border-red-200';
    }
  } else {
    selfPayPanel.classList.add('hidden');
  }
}

// ==================== 타임라인 테이블 렌더링 ====================
function renderTimelineTable(timeline) {
  const tbody = document.getElementById('timeline-tbody');
  tbody.innerHTML = timeline
    .map((row) => {
      const highlight = row.monthlyPreTax > 0 ? 'bg-blue-50/30 font-medium' : 'text-slate-500';
      const stickyCellBg = row.monthlyPreTax > 0 ? 'bg-blue-50' : 'bg-white';
      return `
        <tr class="${highlight} hover:bg-slate-50 transition">
          <td class="px-3 py-2.5 text-center font-semibold text-slate-700 whitespace-nowrap sticky left-0 z-10 ${stickyCellBg} border-r border-slate-200 shadow-[2px_0_5px_-2px_rgba(0,0,0,0.06)]">${row.month}회차</td>
          <td class="px-3 py-2.5 text-right whitespace-nowrap">${formatKRW(row.settle)}</td>
          <td class="px-3 py-2.5 text-right whitespace-nowrap">${formatKRW(row.perf)}</td>
          <td class="px-3 py-2.5 text-right whitespace-nowrap">${formatKRW(row.prop)}</td>
          <td class="px-3 py-2.5 text-right whitespace-nowrap">${formatKRW(row.year2)}</td>
          <td class="px-3 py-2.5 text-right whitespace-nowrap">${formatKRW(row.inc)}</td>
          <td class="px-3 py-2.5 text-right whitespace-nowrap bg-slate-50/70">
            <span class="font-bold text-navy-800">${formatKRW(row.monthlyPreTax)}</span>
            <span class="block text-[11px] text-slate-400">세후 ${formatKRW(row.monthlyAfterTax)}</span>
          </td>
          <td class="px-3 py-2.5 text-right whitespace-nowrap bg-slate-50/70">
            <span class="font-bold text-blue-700">${formatKRW(row.cumulativePreTax)}</span>
            <span class="block text-[11px] text-slate-400">세후 ${formatKRW(row.cumulativeAfterTax)}</span>
          </td>
        </tr>
      `;
    })
    .join('');
}

// ==================== Chart.js 바 차트 렌더링 ====================
function renderCommissionChart(timeline) {
  const ctx = document.getElementById('commission-chart').getContext('2d');
  const labels = timeline.map((r) => `${r.month}회`);
  const monthlyData = timeline.map((r) => r.monthlyPreTax);
  const cumulativeData = timeline.map((r) => r.cumulativePreTax);

  if (commissionChart) {
    commissionChart.destroy();
  }

  commissionChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label: '당월 지급액 (세전)',
          data: monthlyData,
          backgroundColor: 'rgba(28, 59, 110, 0.85)',
          borderRadius: 6,
          order: 2,
        },
        {
          label: '누적 지급액 (세전)',
          data: cumulativeData,
          type: 'line',
          borderColor: '#3b82f6',
          backgroundColor: 'rgba(59, 130, 246, 0.1)',
          borderWidth: 2.5,
          pointRadius: 3,
          tension: 0.25,
          order: 1,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'top' },
        tooltip: {
          callbacks: {
            label: (context) => `${context.dataset.label}: ${formatKRW(context.parsed.y)}`,
          },
        },
      },
      scales: {
        y: {
          beginAtZero: true,
          ticks: {
            callback: (val) => `${(val / 10000).toLocaleString('ko-KR')}만원`,
          },
        },
      },
    },
  });
}
