// 냉털요리 화면 동작
// - 재료 저장·수정·삭제, 임박순 정렬, 남은 일수 계산: 일반 코드 (브라우저 localStorage에 저장)
// - 요리 추천: 서버의 /api/recommend 를 호출 (서버가 외부 AI를 호출)
// - 보유/보유하지 않은 재료 구분: 일반 코드 (내 재료 이름과 AI가 준 재료 이름을 대조)

const STORAGE_KEY = "naengteol.ingredients.v1";
const REQUEST_TIMEOUT_MS = 10000; // 비기능 요구사항: 10초 안에 결과 또는 실패 안내

// ---------------------------------------------------------------------------
// 저장소
function loadIngredients() {
  try {
    const list = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(list) ? list.filter((i) => i && i.id && i.name && i.expiry) : [];
  } catch (_) {
    return [];
  }
}

// 저장한 뒤 다시 읽어서 실제로 남았는지 확인한다. 실패하면 false.
function saveIngredients(list) {
  try {
    const text = JSON.stringify(list);
    localStorage.setItem(STORAGE_KEY, text);
    return localStorage.getItem(STORAGE_KEY) === text;
  } catch (_) {
    return false;
  }
}

function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

// ---------------------------------------------------------------------------
// 날짜 계산 (기기의 현지 날짜 기준)
function todayString() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function isValidDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

// 오늘부터 유통기한까지 남은 일수. 오늘이 유통기한이면 0, 지났으면 음수.
function daysLeft(expiry, today = todayString()) {
  const toUTC = (s) => {
    const [y, m, d] = s.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((toUTC(expiry) - toUTC(today)) / 86400000);
}

function sortByExpiry(list) {
  return list.slice().sort((a, b) => a.expiry.localeCompare(b.expiry) || a.name.localeCompare(b.name, "ko"));
}

function badgeFor(days) {
  if (days < 0) return { text: "폐기", cls: "expired" };
  if (days === 0) return { text: "오늘까지", cls: "soon" };
  if (days <= 3) return { text: `${days}일 남음`, cls: "soon" };
  return { text: `${days}일 남음`, cls: "" };
}

function formatDate(s) {
  const [y, m, d] = s.split("-");
  return `${y}.${m}.${d}까지`;
}

// ---------------------------------------------------------------------------
// 입력 검사
function validateInput(name, date) {
  const errors = {};
  const trimmed = name.trim();
  if (!trimmed) errors.name = "재료 이름을 입력해 주세요.";
  else if (trimmed.length > 30) errors.name = "재료 이름은 30자 이내로 입력해 주세요.";
  if (!date) errors.date = "유통기한을 선택해 주세요.";
  else if (!isValidDate(date)) errors.date = "올바른 날짜를 입력해 주세요.";
  return errors;
}

// ---------------------------------------------------------------------------
// 보유 재료 대조: 공백을 없애고 비교. 두 글자 이상이면 한쪽이 다른 쪽을 포함해도 보유로 본다.
// 예) 내 재료 '대파' ↔ AI 재료 '대파 1대' → 보유
function normalize(s) {
  return String(s).replace(/\s+/g, "").toLowerCase();
}

// 같은 재료를 다르게 부르는 이름 (한 줄 = 같은 재료)
const SYNONYMS = [
  ["달걀", "계란"],
  ["대파", "파"],
  ["쪽파", "실파"],
  ["소고기", "쇠고기", "우육"],
  ["돼지고기", "돈육"],
  ["닭고기", "닭"],
  ["밥", "쌀밥", "공깃밥", "공기밥", "즉석밥", "햇반"],
  ["햄", "스팸", "통조림햄", "캔햄"],
  ["소시지", "소세지", "비엔나소시지", "비엔나"],
  ["고춧가루", "고추가루"],
  ["국간장", "조선간장"],
  ["간장", "진간장", "양조간장"],
  ["케첩", "케찹", "토마토케첩", "토마토케찹"],
  ["마요네즈", "마요"],
  ["식용유", "콩기름", "카놀라유", "포도씨유"],
  ["밀가루", "중력분", "박력분"],
  ["부침가루", "부침개가루"],
  ["참치", "참치캔", "참치통조림"],
  ["당근", "홍당무"],
  ["우유", "흰우유"],
].map((g) => g.map(normalize));

// 소금·물처럼 집에 보통 있는 기본 재료. "보유하지 않은 재료"로 표시하지 않는다.
const BASIC_ITEMS = ["물", "정수", "소금", "꽃소금", "굵은소금", "천일염", "후추", "후춧가루", "설탕", "식용유"].map(normalize);

// "계란 2개", "소금(약간)", "물 500ml" → "계란", "소금", "물"
function coreName(s) {
  return normalize(s)
    .replace(/\(.*?\)|\[.*?\]/g, "")
    .replace(/[0-9½¼¾⅓⅔].*$/, "")
    .replace(/(약간|조금|적당량|적당히|소량|한줌|한꼬집|한큰술|한스푼|반개|한개|두개)$/, "");
}

// 이름이 동의어 묶음에 있으면 묶음 전체를, 아니면 자기 자신만 돌려준다
function nameVariants(s) {
  const core = coreName(s) || normalize(s);
  const group = SYNONYMS.find((g) => g.includes(core));
  return group ? group : [core];
}

// "물 반 컵", "식용유 또는 버터", "물: 2컵", "소금, 후추"처럼 써도 첫 낱말로 기본 재료를 알아본다.
// "물엿"처럼 붙여 쓴 다른 재료는 첫 낱말이 "물엿"이라 기본 재료로 보지 않는다.
function isBasicItem(recipeIngredient) {
  const text = String(recipeIngredient).trim();
  const firstWord = text.split(/[\s,，:：·・()\[\]/|]+/).filter(Boolean)[0] || "";
  const candidates = [coreName(text), coreName(firstWord)];
  return candidates.some((c) => c && BASIC_ITEMS.includes(c));
}

function isOwned(recipeIngredient, ownedNames) {
  if (!normalize(recipeIngredient)) return false;
  const rs = nameVariants(recipeIngredient);
  return ownedNames.some((owned) =>
    nameVariants(owned).some((o) =>
      rs.some((r) => o === r || (o.length >= 2 && r.length >= 2 && (r.includes(o) || o.includes(r))))
    )
  );
}

// ---------------------------------------------------------------------------
// 화면 요소
const $ = (id) => document.getElementById(id);
const addForm = $("add-form");
const addName = $("add-name");
const addDate = $("add-date");
const addStatus = $("add-status");
const listEl = $("ingredient-list");
const listEmpty = $("list-empty");
const listCount = $("list-count");
const recBtn = $("recommend-btn");
const recStatus = $("rec-status");
const recipesEl = $("recipes");
const aiNotice = $("ai-notice");
const usageInfo = $("usage-info");
const itemTemplate = $("ingredient-item");

let ingredients = loadIngredients();
let editingId = null;

function setStatus(el, text, kind = "") {
  el.textContent = text;
  el.className = "status" + (kind ? " " + kind : "");
}

function showFieldErrors(prefix, errors) {
  for (const key of ["name", "date"]) {
    const input = $(`${prefix}-${key}`);
    const err = $(`${prefix}-${key}-error`);
    if (!input || !err) continue;
    err.textContent = errors[key] || "";
    input.setAttribute("aria-invalid", errors[key] ? "true" : "false");
  }
  const first = errors.name ? $(`${prefix}-name`) : errors.date ? $(`${prefix}-date`) : null;
  if (first) first.focus();
}

// ---------------------------------------------------------------------------
// 목록 그리기
function renderList() {
  listEl.textContent = "";
  const sorted = sortByExpiry(ingredients);
  listEmpty.hidden = sorted.length > 0;
  const usable = sorted.filter((i) => daysLeft(i.expiry) >= 0).length;
  listCount.textContent = sorted.length ? `${sorted.length}개 · 사용 가능 ${usable}개` : "";

  for (const item of sorted) {
    const days = daysLeft(item.expiry);
    const li = itemTemplate.content.firstElementChild.cloneNode(true);
    li.dataset.id = item.id;
    if (days < 0) li.classList.add("is-expired");

    if (editingId === item.id) {
      li.replaceChildren(buildEditForm(item));
    } else {
      li.querySelector(".name").textContent = item.name;
      li.querySelector(".date").textContent = formatDate(item.expiry);
      const badge = badgeFor(days);
      const badgeEl = li.querySelector(".badge");
      badgeEl.textContent = badge.text;
      if (badge.cls) badgeEl.classList.add(badge.cls);
      li.querySelector(".edit").setAttribute("aria-label", `${item.name} 수정`);
      li.querySelector(".delete").setAttribute("aria-label", `${item.name} 삭제`);
    }
    listEl.appendChild(li);
  }
}

function buildEditForm(item) {
  const form = document.createElement("form");
  form.className = "edit-form";
  form.noValidate = true;
  form.innerHTML = `
    <div>
      <label for="edit-name">재료 이름</label>
      <input id="edit-name" type="text" maxlength="30" autocomplete="off" aria-describedby="edit-name-error">
      <p class="error" id="edit-name-error" role="alert"></p>
    </div>
    <div>
      <label for="edit-date">유통기한</label>
      <input id="edit-date" type="date" aria-describedby="edit-date-error">
      <p class="error" id="edit-date-error" role="alert"></p>
    </div>
    <div class="row">
      <button type="submit" class="btn small primary">수정 내용 저장</button>
      <button type="button" class="btn small cancel">취소</button>
    </div>
    <p class="status" id="edit-status" role="status" aria-live="polite"></p>`;
  form.querySelector("#edit-name").value = item.name;
  form.querySelector("#edit-date").value = item.expiry;
  return form;
}

// ---------------------------------------------------------------------------
// 재료 등록
addForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const errors = validateInput(addName.value, addDate.value);
  showFieldErrors("add", errors);
  if (Object.keys(errors).length) {
    setStatus(addStatus, "");
    return;
  }
  const item = { id: newId(), name: addName.value.trim(), expiry: addDate.value };
  const next = [...ingredients, item];
  if (!saveIngredients(next)) {
    // 저장 결과를 확인하지 못하면 입력값을 그대로 두고 다시 저장하게 한다.
    setStatus(addStatus, "저장하지 못했어요. 입력한 내용은 그대로 두었으니 다시 저장해 주세요.", "fail");
    return;
  }
  ingredients = next;
  setStatus(addStatus, `'${item.name}'을(를) 저장했어요.`, "ok");
  addName.value = "";
  addDate.value = "";
  addName.focus();
  renderList();
});

// 목록의 수정·삭제·취소 버튼
listEl.addEventListener("click", (e) => {
  const li = e.target.closest(".ingredient");
  if (!li) return;
  const id = li.dataset.id;
  const item = ingredients.find((i) => i.id === id);
  if (!item) return;

  if (e.target.closest(".edit")) {
    editingId = id;
    renderList();
    $("edit-name").focus();
  } else if (e.target.closest(".cancel")) {
    editingId = null;
    renderList();
    focusItemButton(id, ".edit");
  } else if (e.target.closest(".delete")) {
    if (!confirm(`'${item.name}'을(를) 목록에서 삭제할까요?`)) return;
    const next = ingredients.filter((i) => i.id !== id);
    if (!saveIngredients(next)) {
      setStatus(addStatus, "삭제하지 못했어요. 다시 시도해 주세요.", "fail");
      return;
    }
    ingredients = next;
    if (editingId === id) editingId = null;
    setStatus(addStatus, `'${item.name}'을(를) 삭제했어요.`, "ok");
    renderList();
  }
});

// 수정 내용 저장
listEl.addEventListener("submit", (e) => {
  if (!e.target.classList.contains("edit-form")) return;
  e.preventDefault();
  const name = $("edit-name").value;
  const date = $("edit-date").value;
  const errors = validateInput(name, date);
  showFieldErrors("edit", errors);
  if (Object.keys(errors).length) return;

  const next = ingredients.map((i) => (i.id === editingId ? { ...i, name: name.trim(), expiry: date } : i));
  if (!saveIngredients(next)) {
    setStatus($("edit-status"), "저장하지 못했어요. 수정한 내용은 그대로 두었으니 다시 저장해 주세요.", "fail");
    return;
  }
  const id = editingId;
  ingredients = next;
  editingId = null;
  setStatus(addStatus, `'${name.trim()}'의 수정 내용을 저장했어요.`, "ok");
  renderList();
  focusItemButton(id, ".edit");
});

function focusItemButton(id, selector) {
  const btn = listEl.querySelector(`[data-id="${CSS.escape(id)}"] ${selector}`);
  if (btn) btn.focus();
}

// ---------------------------------------------------------------------------
// 요리 추천
let dailyLimit = null;
let limitReached = false;
let resetTimer = null;

async function refreshUsage() {
  try {
    const res = await fetch("/api/usage");
    if (!res.ok) throw new Error();
    const data = await res.json();
    showRemaining(data.remaining, data.limit, data.resetAt);
  } catch (_) {
    usageInfo.textContent = "";
  }
}

// 남은 횟수 표시. 0회면 버튼을 잠그고, 한도가 열리는 시각(한국 시간 자정)에 다시 확인한다.
// 버튼을 잠그는 것은 안내용이며, 실제 차단은 서버가 한다.
function showRemaining(remaining, limit, resetAt) {
  if (typeof limit === "number") dailyLimit = limit;
  if (typeof remaining !== "number") return;
  usageInfo.textContent = `오늘 남은 추천 ${remaining}회${dailyLimit ? ` / ${dailyLimit}회` : ""}`;
  limitReached = remaining <= 0;
  recBtn.disabled = limitReached;
  recBtn.textContent = limitReached ? "오늘 추천을 모두 사용했어요" : "요리 추천받기";
  if (limitReached && resetAt) {
    if (!recStatus.textContent) {
      setFailure("오늘 추천 횟수를 모두 사용했어요.", null, "오늘 밤 12시(한국 시간)에 다시 열려요.");
    }
    clearTimeout(resetTimer);
    const wait = Math.max(1000, new Date(resetAt) - Date.now() + 1000);
    resetTimer = setTimeout(async () => {
      await refreshUsage();
      if (!limitReached) setStatus(recStatus, "날짜가 바뀌어 추천을 다시 받을 수 있어요.", "ok");
    }, Math.min(wait, 2147483000));
  }
}

// 실패 안내: 무엇이 안 됐는지 + 원인 + 할 일을 줄을 나눠 보여 준다.
function setFailure(message, cause, hint) {
  const lines = [message];
  if (cause) lines.push(`원인: ${cause}`);
  if (hint) lines.push(`할 일: ${hint}`);
  setStatus(recStatus, lines.join("\n"), "fail");
}

recBtn.addEventListener("click", async () => {
  const usable = sortByExpiry(ingredients).filter((i) => daysLeft(i.expiry) >= 0);
  if (usable.length === 0) {
    // 빈 입력이면 서버·AI를 호출하지 않는다.
    setStatus(
      recStatus,
      ingredients.length
        ? "유통기한이 남은 재료가 없어요. 사용할 수 있는 재료를 먼저 등록해 주세요."
        : "등록된 재료가 없어요. 재료를 먼저 등록해 주세요.",
      "fail"
    );
    return;
  }

  recBtn.disabled = true;
  recBtn.textContent = "요리를 찾고 있어요…";
  setStatus(recStatus, "추천을 만들고 있어요. 잠시만 기다려 주세요.");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch("/api/recommend", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ingredients: usable.map((i) => ({ name: i.name, daysLeft: daysLeft(i.expiry) })) }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !Array.isArray(data.recipes)) {
      setFailure(
        data.message || "요리를 불러오지 못했어요.",
        data.cause || `앱 서버가 처리하지 못했어요. (앱 서버 응답 ${res.status})`,
        data.hint || "잠시 뒤 다시 시도해 주세요."
      );
      showRemaining(data.remaining, data.limit, data.resetAt);
      return;
    }
    showRemaining(data.remaining, data.limit, data.resetAt);
    renderRecipes(data.recipes, usable);
    setStatus(recStatus, "요리 3개를 추천했어요. 만들 요리를 골라 보세요.", "ok");
  } catch (err) {
    // 시간 초과·네트워크 오류: 재료 목록은 그대로 두고 안내만 한다.
    if (err.name === "AbortError") {
      setFailure(
        "요리를 불러오지 못했어요.",
        `${REQUEST_TIMEOUT_MS / 1000}초 안에 앱 서버의 답을 받지 못했어요. (시간 초과)`,
        "잠시 뒤 다시 시도해 주세요."
      );
    } else {
      setFailure(
        "요리를 불러오지 못했어요.",
        "앱 서버에 연결하지 못했어요. (서버 꺼짐 또는 인터넷 연결 문제)",
        "서버(npm start)가 켜져 있는지, 인터넷이 연결되어 있는지 확인해 주세요."
      );
    }
    refreshUsage();
  } finally {
    clearTimeout(timer);
    recBtn.disabled = limitReached;
    recBtn.textContent = limitReached ? "오늘 추천을 모두 사용했어요" : "요리 추천받기";
  }
});

function renderRecipes(recipes, usable) {
  const ownedNames = usable.map((i) => i.name);
  recipesEl.textContent = "";

  recipes.forEach((recipe, idx) => {
    const card = document.createElement("article");
    card.className = "recipe";

    const h3 = document.createElement("h3");
    h3.textContent = `${idx + 1}. ${recipe.name}`;
    card.appendChild(h3);

    const h4a = document.createElement("h4");
    h4a.textContent = "필요한 재료";
    card.appendChild(h4a);

    const tags = document.createElement("ul");
    tags.className = "tags";
    let haveCount = 0;
    const missing = [];
    for (const ing of recipe.ingredients) {
      const owned = isOwned(ing, ownedNames);
      const basic = !owned && isBasicItem(ing);
      const li = document.createElement("li");
      if (owned) {
        li.className = "tag have";
        li.textContent = `✓ ${ing}`;
        haveCount += 1;
      } else if (basic) {
        // 기본 재료는 따로 표시하지 않고 이름만 보여 준다
        li.className = "tag basic";
        li.textContent = ing;
      } else {
        li.className = "tag missing";
        li.textContent = `${ing} · 보유하지 않은 재료`;
        missing.push(ing);
      }
      tags.appendChild(li);
    }
    card.appendChild(tags);

    const summary = document.createElement("p");
    summary.className = "summary";
    summary.textContent = missing.length
      ? `보유 ${haveCount}개 · 보유하지 않은 재료 ${missing.length}개`
      : `보유하지 않은 재료가 없어요 (보유 ${haveCount}개)`;
    card.appendChild(summary);

    const h4b = document.createElement("h4");
    h4b.textContent = "레시피";
    card.appendChild(h4b);

    const ol = document.createElement("ol");
    ol.className = "steps";
    for (const step of recipe.steps) {
      const li = document.createElement("li");
      li.textContent = step;
      ol.appendChild(li);
    }
    card.appendChild(ol);

    const choose = document.createElement("button");
    choose.type = "button";
    choose.className = "btn small choose";
    choose.textContent = "이 요리로 정하기";
    choose.addEventListener("click", () => {
      recipesEl.querySelectorAll(".recipe").forEach((c) => {
        c.classList.remove("chosen");
        const b = c.querySelector(".choose");
        b.textContent = "이 요리로 정하기";
        b.setAttribute("aria-pressed", "false");
      });
      card.classList.add("chosen");
      choose.textContent = "오늘의 요리 ✓";
      choose.setAttribute("aria-pressed", "true");
      setStatus(recStatus, `오늘은 '${recipe.name}'(으)로 정했어요.`, "ok");
    });
    choose.setAttribute("aria-pressed", "false");
    card.appendChild(choose);

    recipesEl.appendChild(card);
  });
  aiNotice.hidden = false;
}

// ---------------------------------------------------------------------------
// 다른 탭에서 바뀌었을 때 목록 갱신
window.addEventListener("storage", (e) => {
  if (e.key === STORAGE_KEY) {
    ingredients = loadIngredients();
    renderList();
  }
});

renderList();
refreshUsage();
