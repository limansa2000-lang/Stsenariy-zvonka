// ==UserScript==
// @name         TutorOnline — Сценарий звонка
// @namespace    https://github.com/limansa2000-lang
// @version      1.0.0
// @description  Отдельный семиступенчатый сценарий звонка с сохранением ответов и калькулятором.
// @author       Limansa
// @match        https://administration.tutoronline.ru/Pupil/PupilDetails?user*
// @match        https://administration.tutoronline.ru/Teacher/TeacherProfileDetails/*
// @grant        GM_setValue
// @grant        GM_getValue
// @run-at       document-idle
// ==/UserScript==

(async function () {
  "use strict";

  "use strict";

  const escapeHtml = (s) =>
    String(s).replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#039;",
        })[c],
    );

  // The page type (pupil or teacher card) determines the available roles and the
  // genitive owner noun used in UI captions.
  const TEACHER_PATH_RE = /\/Teacher\/TeacherProfileDetails\/([^/?#]+)/i;

  /**
   * Returns the card ID sent as AddEvent.PupilID; the endpoint expects this field for teacher cards too.
   *
   * The pupil card passes the ID in the query string (several parameter spellings are accepted),
   * the teacher card passes it in the path.
   *
   * @returns {string} Card ID, or an empty string if it cannot be determined.
   */
  function getCurrentPupilId() {
    const teacherMatch = TEACHER_PATH_RE.exec(window.location.pathname);
    if (teacherMatch) return decodeURIComponent(teacherMatch[1]).trim();
    const params = new URLSearchParams(String(window.location.search || ""));
    const value =
      params.get("userID") ||
      params.get("userId") ||
      params.get("userid") ||
      params.get("pupilId") ||
      params.get("pupilID");
    return value ? String(value).trim() : "";
  }

  const PAYMENT_APP_HOST_TAG = "pa-payment-links";

  const DRAFT_TTL_MS = 14 * 24 * 60 * 60 * 1000;

  let currentTheme = "light";

  // Used until the user picks a theme, so both scripts on the page start with the same theme.
  function detectPaymentAppTheme() {
    const root = document
      .querySelector(PAYMENT_APP_HOST_TAG)
      ?.shadowRoot?.querySelector(".pa-root");
    return root?.classList.contains("dark") ? "dark" : "light";
  }

  async function copyToClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      // The Clipboard API is unavailable on insecure origins or when permission is denied.
      const area = document.createElement("textarea");
      area.value = text;
      area.style.cssText = "position:fixed;opacity:0;";
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
  }

  // say: [phrase, answerKey?, answerValue?]; ask: [key, label, options, required]
  const GUIDE_STEPS = [
    { t: "Приветствие", say: [["Добрый день, [имя]! :) (дождаться ответа)"], ["Меня зовут [ваше имя], менеджер школы ТьюторОнлайн. Звоню уточнить, как прошёл урок."], ["[Преподаватель], спасибо за урок! Вы можете отключаться."]], ask: [] },
    { t: "Впечатления", say: [["Как вам урок, всё понравилось?"], ["Здорово! Что понравилось больше всего?", "liked", "Да"], ["Жаль. Расскажите, что пошло не так и какой репетитор нужен?", "liked", "Нет"], ["Оцените урок от 1 до 10. Почему такая оценка?"]],
      ask: [["liked", "Понравился?", ["Да", "Нет"], 1], ["favorite", "Что понравилось больше всего?", null, 0], ["rating", "Оценка", ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "Не стал оценивать"], 1]] },
    { t: "Расписание", say: [["Планируете заниматься с этим репетитором? Уже договорились о расписании?"], ["По каким дням и во сколько вам удобно?"], ["Ближайший такой день уже скоро — начинаем с него?"]],
      ask: [["days", "Дни", ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"], 1], ["start", "Время (пояс) и дата старта", null, 1]] },
    { t: "Предметы и цель", say: [["Уроки с одного баланса — на любые предметы. Планируете подтягивать что-то ещё?"], ["Сколько раз в неделю и до какого срока?"]],
      ask: [["subj", "Ещё предметы", ["Нет", "Математика", "Русский язык", "Английский язык", "Физика", "Химия", "Биология", "Обществознание", "История", "Литература", "География", "Немецкий язык", "Французский язык", "Испанский язык", "Китайский язык", "Другое"], 1], ["freq", "Занятий в неделю", ["1", "2", "3", "4", "5", "6", "7"], 1], ["goal", "Цель / срок", null, 1]] },
    { t: "Тариф и стоимость", priceCalc: 1, say: [["Уже присматривали пакет на сайте или помочь подобрать выгодный под ваш график?"], ["Отличный выбор. Покажу, сколько можно сэкономить на пакете под вашу цель?", "seen", "Да"]],
      ask: [["seen", "Тарифы видел?", ["Да", "Нет"], 1], ["budget", "Пакет / бюджет клиента", null, 1]] },
    { t: "Пакет и оплата", calc: 1, say: [["Подходит ли вам такой тариф? (дождаться ответа)"], ["Удобно оплатить целиком или разбить на части? На сколько месяцев?"], ["4 платежа по [split] раз в 2 недели, первый сегодня.", "pay", "Сплит"], ["Беспроцентная рассрочка Т-Банка, первый платёж в следующем месяце.", "pay", "Т-Банк"], ["А чем именно не подходит рассрочка от банка? (затем предложить внутреннюю)", "pay", "Внутренняя"]],
      ask: [["pay", "Оплата", ["Целиком", "Сплит", "Т-Банк", "Внутренняя", "Stripe", "Finbox"], 1]] },
    { t: "Закрытие", say: [["Давайте оплатим сейчас, чтобы закрепить преподавателя и время. Куда направить ссылку?"], ["Отправил, дошло? Я остаюсь на линии.", "result", "Оплата в звонке"], ["При оплате в течение часа после урока за вами бонус [+6 уроков]. Успеете?", "result", "Час"], ["К какому точному времени сегодня оплатите? Бонус зафиксирую до него.", "result", "Дедлайн"], ["Во сколько вам перезвонить? Предлагаю [время] или [время].", "result", "Перезвон"]],
      ask: [["result", "Договорились", ["Оплата в звонке", "Час", "Дедлайн", "Перезвон", "Отказ"], 1], ["deadline", "Точное время (если не сейчас)", null]] },
  ];

  const GUIDE_OBJECTIONS = {
    "Урок прошёл так себе, не знаю, понравилось ли": { label: "Урок не зашёл", response: "Понимаю, бывает, что после первого урока остаётся смешанное впечатление — это нормально, вы же впервые познакомились с преподавателем. Расскажите, что именно смутило: темп, подача, контакт? Мне важно это услышать, потому что у нас как раз есть возможность перепланировать занятие — поменять преподавателя или скорректировать формат под то, что вам нужно. Давайте разберёмся по конкретике, а не по общему ощущению." },
    "Мы ещё не решили, сколько раз в неделю": { label: "Не определились с частотой", response: "Это как раз нормально — давайте определим вместе, исходя из цели. Скажите, какая задача: подтянуть текущую успеваемость, закрыть пробелы или готовиться к экзамену? От этого зависит частота. Если цель — оценки в четверти, обычно хватает 2 занятий в неделю. Если ОГЭ/ЕГЭ или серьёзные пробелы — 3, иногда 4. Какой у вас горизонт — к какому сроку нужен результат?" },
    "Мы хотим сначала попробовать, а потом решим": { label: "Хотим сначала попробовать", response: "Понимаю, это разумно — не покупать сразу много. Но давайте я вам покажу одну цифру, которая обычно меняет решение. Вы же знаете, что один урок поурочно стоит [2000 ₽]? Так вот: если брать пакетом, тот же самый урок выходит [1300 ₽] — то есть почти в полтора раза дешевле. Разница — [700 ₽] с каждого занятия. Если вы всё равно планируете заниматься хотя бы месяц-два, поурочно вы просто переплатите [сумма] за то же самое. Смысл платить больше? Давайте я подберу пакет под вашу цель — не максимальный, а столько, сколько реально нужно, но уже по цене пакета.", followup: "Именно поэтому и предлагаю посчитать. Один урок — [2000 ₽]. Пакет на [N] уроков — [1300 ₽] за урок. То есть за те же деньги, что вы отдали бы за [N] уроков поурочно, вы получаете [N + X] уроков в пакете. Вы не переплачиваете — вы получаете больше занятий за ту же сумму. Давайте я посчитаю под ваш срок: сколько месяцев планируете заниматься?" },
    "Дорого. Мы не готовы столько платить": { label: "Дорого", response: "Понимаю, цена — важный вопрос. Давайте разложу, из чего она складывается. Вы говорили, что цель — [цель клиента] к [срок]. Под это нужен [N] уроков — это [сумма], но одно занятие выходит [1300 ₽], а не [2000 ₽] поурочно. То есть вы платите не «дорого», а меньше за то же самое, потому что берёте пакетом. Если сравнивать с частником — у него [2000–2500 ₽] за урок без программы и без гарантии замены. Здесь вы получаете программу, преподавателя под цель и возможность поменять репетитора. Подходит такой вариант?" },
    "А можно только несколько занятий, а не пакет?": { label: "Только несколько занятий", response: "Можно, конечно — поурочно у нас [2000 ₽] за занятие. Но давайте посчитаем: в пакете на 64 урока одно занятие выходит [1300 ₽]. Разница — [700 ₽] с каждого урока. Если вы планируете заниматься хотя бы [N] месяцев, поурочно вы просто переплатите [сумма] за то же самое. Смысл платить больше? Давайте я подберу минимальный пакет под вашу цель — не 64, а столько, сколько реально нужно, но уже по цене пакета." },
    "Нам не нужен большой пакет, мы хотим попробовать": { label: "Не хотим большой пакет", response: "Согласен, большой пакет сразу — это лишнее давление. Давайте не большой, а минимальный пакет — [например, 8 уроков]. Это ровно тот формат «попробовать», но по цене пакета, а не поурочно: [1300 ₽] за урок вместо [2000 ₽]. Если пойдёт — перейдёте на больший пакет с ещё лучшей ценой, разницу доплатите. Если нет — вернём или поменяем репетитора. То есть вы пробуете, но не переплачиваете. Ставим минимальный пакет?" },
    "Я подумаю, посоветуюсь с мужем/женой": { label: "Посоветуюсь с супругом", response: "Конечно, решение семейное — это нормально. Но давайте я помогу вам с этим разговором, чтобы вы не пересказывали всё по памяти. Скажите, что именно вы хотите обсудить — цену, формат, преподавателя? И давайте зафиксируем: я бронирую за вами преподавателя и слот до [конкретное время, например, завтра 18:00], а вы мне в это время говорите «да» или «нет». Так вы ничего не теряете, а решение принимаете спокойно. Договорились?" },
    "Давайте завтра/после праздников решим": { label: "Решим завтра / после праздников", response: "Завтра — это хорошо, но давайте договоримся по-конкретному: завтра во сколько вам удобно, чтобы я набрал? В [время]. И важный момент: бонус [название] и бронь за преподавателем действуют до [конкретный дедлайн]. Если завтра подтверждаете — всё остаётся. Если нет — слот уходит другому, и бонус сгорает." },
    "А если не понравится?": { label: "А если не понравится?", response: "Хороший вопрос — и именно поэтому у нас есть возврат и замена репетитора. То есть вы не рискуете: если преподаватель не подойдёт — меняем на другого, если формат не зайдёт — возвращаем. Вы платите за результат, а не за лотерею. Это как раз то, чего нет у частника: там вы остаётесь один на один с «не понравилось». Здесь — школа, которая отвечает за подбор. Так что риск у вас минимальный. Давайте тогда стартуем с [минимальный пакет] — и посмотрим по ходу?" },
    "Куда оплачивать? Я потом сам найду": { label: "Где оплатить? Найду сам", response: "Ссылку я вам отправлю прямо сейчас, в мессенджер — чтобы не искать. Но важный момент: скидка/бонус действует только при оплате в течение [срок, например, 24 часов]. Если вы оплатите потом сами — уже по обычной цене, и слот может уйти. Давайте я отправляю ссылку сейчас, вы оплачиваете в течение [срок], и я сразу закрепляю за вами преподавателя и цену." },
    "У меня нет времени сейчас оплачивать": { label: "Нет времени оплатить", response: "Понимаю, бывает. Тогда давайте не «когда-нибудь», а конкретно: когда у вас будет 2 минуты — сегодня в [время] или завтра в [время]? Я в это время наберу или напомню, и вы оплатите. Бронь и скидка держатся до [дедлайн]. Во сколько удобнее?" },
    "Я не уверен(а), что это нам подходит": { label: "Не уверен, что подойдёт", response: "Понимаю. Давайте разберёмся, что именно вызывает сомнение — чтобы я не гадал. Это про цену, про преподавателя, про формат или про цель? Скажите честно, что ближе — и я под это дам конкретику." },
    "Нет, спасибо, мы отказываемся": { label: "Отказываемся", response: "Понял, спасибо, что сказали прямо. Один вопрос, чтобы я не гадал: отказ из-за цены, преподавателя, формата или цели? Если из-за цены — у нас есть варианты под бюджет; если из-за преподавателя — меняем; если из-за формата — корректируем. Скажите, что ближе — и я подскажу, есть ли решение. Если решения нет — я не буду навязываться." },
    "Дайте мне время подумать до завтра": { label: "Нужно подумать до завтра", response: "Хорошо, «подумать» — это нормально. Но давайте я вам сэкономлю вечер: скажите, что именно вы хотите обдумать — цену, преподавателя, формат или цель? Если это что-то из этого, я прямо сейчас дам конкретику, и думать будет не о чем. Если после этого всё равно останется вопрос — тогда зафиксируем время на завтра. Что ближе — цена, преподаватель, формат или цель?" }
  };

  async function mountCallGuide() {
    const id = getCurrentPupilId();
    // только карточка ученика с id в адресе
    if (TEACHER_PATH_RE.test(window.location.pathname) || !id) return;
    const KEY = "call_guide";
    const all = (await GM_getValue(KEY, {})) || {};
    Object.keys(all).forEach((k) => { if (Date.now() - all[k].at > DRAFT_TTL_MS) delete all[k]; });
    let s = all[id]?.s || {};
    let open = false;
    const save = () => { all[id] = { s, at: Date.now() }; GM_setValue(KEY, all); };

    const host = document.createElement("pa-call-guide");
    host.style.cssText = "position:fixed;z-index:2147482000;left:0;bottom:0";
    const root = host.attachShadow({ mode: "open" });
    // Тема: пока не выбрана кнопкой, следует за браузером; выбор общий для всех учеников.
    const dark = window.matchMedia("(prefers-color-scheme: dark)");
    let savedTheme = await GM_getValue("call_theme", "");
    const applyTheme = () => { host.dataset.theme = savedTheme || (dark.matches ? "dark" : "light"); };
    applyTheme();
    dark.addEventListener("change", applyTheme);
    document.body.appendChild(host);

    const last = GUIDE_STEPS.length; // index of the final screen
    const missing = (st) => st.ask.filter(([k, , , req]) => req && !s[k]?.length).map((a) => a[1].replace("?", ""));
    const status = (st, i) => {
      const touched = st.ask.length ? st.ask.some(([k]) => s[k]?.length) : s.passed?.[i];
      return !touched ? "—" : missing(st).length ? "partial" : "done";
    };
    const summary = () => [
      s.favorite?.trim() ? `Что понравилось: ${s.favorite.trim()}` : "",
      s.rating && s.rating !== "Не стал оценивать" ? `Оценка: ${s.rating}/10` : "",
      s.why?.trim() ? `Причина оценки: ${s.why.trim()}` : "",
      s.days?.length ? `Дни: ${[].concat(s.days).join(", ")}` : "",
      s.start?.trim() ? `Время и дата: ${s.start.trim()}` : "",
      s.subj?.length ? `Предметы: ${[].concat(s.subj).filter(x=>x!=="Нет").join(", ")}` : "",
      s.freq ? `Занятий в неделю: ${s.freq}` : "",
      s.goal?.trim() ? `Цель / срок: ${s.goal.trim()}` : "",
      s.pay ? `Оплата: ${s.pay}` : "",
      s.result ? `Договорённость: ${s.result}` : "",
      s.deadline?.trim() ? `Время оплаты / связи: ${s.deadline.trim()}` : "",
      ...GUIDE_STEPS.map((_,i)=>s["note"+i]?.trim()).filter(Boolean)
    ].filter(Boolean).join("\n");

    const num = (k) => Number(String(s[k] || "").replace(/\s/g, "").replace(",", ".")) || 0;
    const fill = (text) => {
      const n = num("cn"), p = num("cp"), b = num("cb");
      const rub = (v) => (v > 0 ? Math.round(v).toLocaleString("ru-RU") + " ₽" : "…");
      const map = { n: n || "…", p: rub(p), b: rub(b), e: rub(b ? n * (b - p) : 0), split: rub((n * p) / 4) };
      return text.replace(/\[(n|p|b|e|split)\]/g, (_, k) => map[k]);
    };
    const field = (k, ph) => `<input data-k="${k}" placeholder="${ph}" value="${escapeHtml(s[k] || "")}">`;
    const chip = (k, v) => `<button class="c ${[].concat(s[k] || []).includes(v) ? "on" : ""}" data-k="${k}" data-v="${v}">${v}</button>`;
    const phrases = (st, stepIndex, offset = 0) => st.say.map(([t, k, v], n) => ({ t, phraseIndex: n + offset, visible: !k || [].concat(s[k] || []).includes(v) }))
      .filter((item) => item.visible).map(({ t, phraseIndex }) => {
        const checked = !!s.sayDone?.[`${stepIndex}:${phraseIndex}`];
        const special = t.includes("спасибо за урок! Вы можете отключаться.");
        const branch = false;
        return `<label class="phrase ${checked ? "checked" : "unchecked"} ${special ? "phrase-special" : ""} ${branch ? "phrase-branch" : ""}" style="--stage-hue:${[260,286,210,165,42,320,190][stepIndex] || 260}">
          <input type="checkbox" data-phrase="${stepIndex}:${phraseIndex}" ${checked ? "checked" : ""}>
          <span>${escapeHtml(fill(t))}</span></label>`;
      }).join("");

    const MONTHS_RU = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
    const monthOptions = (q = s) => MONTHS_RU.map((m, i) => `<option value="${i}" ${Number(q.priceMonth ?? new Date().getMonth()) === i ? "selected" : ""}>${m}</option>`).join("");
    // Единый прайс: из него считается стоимость и строятся таблицы «тарифные вилки».
    // Пары [от скольких ак. уроков, цена за 45 мин.], по возрастанию.
    const PRICE_TABLES = {
      base: {
        standard: [[1, 2000], [8, 1890], [16, 1701], [32, 1580], [64, 1365], [128, 1240], [200, 950]],
        avito48: [[1, 1600], [2, 1300], [10, 1200], [16, 990], [48, 850]],
        avito64: [[1, 1600], [3, 1300], [16, 1150], [32, 950], [48, 900], [64, 750]],
      },
      premium: {
        standard: [[1, 2800], [8, 2546], [16, 2331], [32, 2048], [64, 1840], [128, 1581], [200, 1206]],
        avito48: [[1, 2240], [2, 1820], [10, 1680], [16, 1390], [48, 1190]],
        avito64: [[1, 2150], [3, 1750], [16, 1550], [32, 1280], [48, 1220], [64, 1050]],
      },
    };
    const TARIFF_NAMES = { standard: "Стандарт", avito48: "Avito 48", avito64: "Avito 64" };
    const tariffKey = (kind, avitoGroup) => kind !== "avito" ? "standard" : avitoGroup === "other" ? "avito64" : "avito48";
    const priceTier = (q, units) => {
      const table = PRICE_TABLES[q.premium ? "premium" : "base"][tariffKey(q.priceType, q.avitoGroup)];
      return [...table].reverse().find(([from]) => units >= from)[1];
    };
    const rateTables = (premium) => Object.entries(PRICE_TABLES[premium ? "premium" : "base"]).map(([key, table]) =>
      `<strong>${TARIFF_NAMES[key]}${premium ? " Премиум" : ""}</strong><table><tr><th>Количество ак. уроков</th><th>Цена за 45 мин.</th></tr>${table.map(([from, price], i) => {
        const next = table[i + 1]?.[0];
        const range = !next ? `${from} и более` : next - 1 === from ? `${from}` : `${from}–${next - 1}`;
        return `<tr><td>${range}</td><td>${price.toLocaleString("ru-RU")} ₽</td></tr>`;
      }).join("")}</table>`).join("");
    const premiumSwitch = (q, attr) => `<label class="premium-switch"><input type="checkbox" role="switch" ${attr}="premium" ${q.premium ? "checked" : ""}><span>Премиум</span></label>`;
    const calcPrice = (q = s) => {
      const now = new Date();
      const month = Number(q.priceMonth ?? now.getMonth());
      let year = now.getFullYear();
      if (month < now.getMonth()) year += 1;
      const duration = Math.max(1, Math.min(24, Number(q.priceMonths || 3)));
      const start = new Date(Date.UTC(year, month, 1));
      const end = new Date(Date.UTC(year, month + duration, 1));
      const weeks = Math.max(1, (end - start) / 604800000);
      const frequency = Math.max(1, Math.min(7, Number(q.priceFrequency || s.freq || 2)));
      const minutes = Number(q.priceMinutes || 45);
      const calculatedSessions = Math.max(1, Math.round(weeks * frequency));
      const manualSessions = Number(String(q.priceManualSessions || "").replace(",", "."));
      const sessions = Number.isFinite(manualSessions) && manualSessions > 0
        ? Math.ceil(manualSessions)
        : calculatedSessions;
      // A 45-minute academic lesson is the pricing unit. Always round fractions upward.
      const units = Math.ceil((sessions * minutes) / 45);
      const own = Number(String(q.priceRate || "").replace(",", "."));
      const rate = own > 0 ? own : priceTier(q, units);
      const total = units * rate;
      const fmt = (n) => Math.round(n).toLocaleString("ru-RU");
      return { weeks, sessions, units, rate, total, minutes, calculatedSessions };
    };
    const calcResults = (c) => `<div><small>Период расчёта</small><strong>${c.weeks.toLocaleString("ru-RU", { maximumFractionDigits: 1 })} нед.</strong></div><div><small>Занятий</small><strong>${c.sessions}</strong></div><div><small>Ак. уроков по 45 мин.</small><strong>${c.units}</strong></div><div><small>Цена за 45 мин.</small><strong>${c.rate.toLocaleString("ru-RU")} ₽</strong></div><div class="calc-total"><small>Итого</small><strong>${c.total.toLocaleString("ru-RU")} ₽</strong></div>`;
    const calcGrid = (q, attr) => `<div class="calc-grid">
          <label>Тип цены<select ${attr}="priceType"><option value="standard" ${(!q.priceType || q.priceType === "standard") ? "selected" : ""}>Стандарт</option><option value="avito" ${q.priceType === "avito" ? "selected" : ""}>Avito</option></select></label>
          <label>Месяц начала<select ${attr}="priceMonth">${monthOptions(q)}</select></label>
          <label>Срок обучения<select ${attr}="priceMonths">${Array.from({length:24},(_,i)=>`<option value="${i+1}" ${Number(q.priceMonths || 3)===i+1?"selected":""}>${i+1} ${i===0?"месяц":i<4?"месяца":"месяцев"}</option>`).join("")}</select></label>
          <label>Занятий в неделю<select ${attr}="priceFrequency">${[1,2,3,4,5,6,7].map(n=>`<option value="${n}" ${Number(q.priceFrequency || s.freq || 2)===n?"selected":""}>${n}</option>`).join("")}</select></label>
          <label>Количество занятий вручную<input type="number" min="1" step="1" inputmode="numeric" ${attr}="priceManualSessions" value="${escapeHtml(q.priceManualSessions || "")}" placeholder="По расчёту, если пусто"></label>
          <label>Длительность занятия<select ${attr}="priceMinutes">${[30,45,60,90].map(n=>`<option value="${n}" ${Number(q.priceMinutes || 45)===n?"selected":""}>${n} минут</option>`).join("")}</select></label>
          <label class="avito-group" ${q.priceType === "avito" ? "" : "hidden"}>Аккаунт Avito<select ${attr}="avitoGroup"><option value="special" ${q.avitoGroup !== "other" ? "selected" : ""}>Avito 48</option><option value="other" ${q.avitoGroup === "other" ? "selected" : ""}>Avito 64</option></select></label>
        </div>`;
    const cmpCopy = () => Object.fromEntries(["priceType", "priceMonth", "priceMonths", "priceFrequency", "priceManualSessions", "priceMinutes", "avitoGroup", "premium"]
      .map((key) => [key, key === "priceFrequency" ? s[key] || s.freq : s[key]]).filter(([, value]) => value !== undefined));
    const cmpResult = () => {
      const a = calcPrice(), b = calcPrice(s.cmp);
      const rub = (n) => `${Math.abs(Math.round(n)).toLocaleString("ru-RU")} ₽`;
      const verdict = (d, more, less) => d > 0 ? `${more} <b>${rub(d)}</b>` : d < 0 ? `${less} <b>${rub(d)}</b>` : "Разницы в стоимости нет";
      const row = (name, x, y) => `<tr><th>${name}</th><td>${x}</td><td>${y}</td></tr>`;
      return `<div class="calc-result">${calcResults(b)}</div>
        <h4>Сравнение</h4><table class="cmp-table">${row("", "Слева", "Справа")}${row("Ак. уроков", a.units, b.units)}${row("Цена за 45 мин.", rub(a.rate), rub(b.rate))}${row("Итого", rub(a.total), rub(b.total))}</table>
        <p class="cmp-verdict">${verdict(b.total - a.total, "По варианту справа клиент заплатит больше на", "По варианту справа клиент заплатит меньше на")}</p>
        <p class="cmp-verdict">За ${b.units} ак. ур. по цене справа вместо цены слева: ${verdict((b.rate - a.rate) * b.units, "переплата", "экономия")}</p>`;
    };
    const comparePanel = () => {
      if (!open || !s.cmpOpen || (s.i || 0) !== 4) return "";
      return `<aside class="objection-drawer cmp-drawer"><header class="objection-head"><h4>Калькуляция</h4><button data-a="cmp-toggle" aria-label="Закрыть">✕</button></header>
        <div class="cmp-body"><button data-a="cmp-copy">Скопировать из левого</button>
        ${premiumSwitch(s.cmp, "data-c")}
        ${calcGrid(s.cmp, "data-c")}
        <div class="calc-grid"><label>Свой тариф, ₽ за 45 мин.<input type="number" min="0" inputmode="numeric" data-c="priceRate" value="${escapeHtml(s.cmp.priceRate || "")}" placeholder="По сетке, если пусто"></label></div>
        <div class="cmp-out">${cmpResult()}</div></div></aside>`;
    };
    const priceCalculator = () => {
      const c = calcPrice();
      return `<div class="price-box"><h4>Калькулятор стоимости</h4>
        ${premiumSwitch(s, "data-k")}
        ${calcGrid(s, "data-k")}
        <div class="calc-result">${calcResults(c)}</div>
        <details class="rate-details"><summary>Посмотреть тарифные вилки</summary>
          ${rateTables(s.premium)}
          <p class="calc-note">Цена указана за один академический урок (45 минут). Дробное количество академических уроков округляется вверх.</p>
        </details></div>
        <button class="main" data-a="cmp-toggle">Калькуляция</button>`;
    };

    const stageFlow = (i) => {
      const st = GUIDE_STEPS[i];
      const phrase = (j) => phrases({ say: [st.say[j]] }, i, j);
      const ask = (j) => {
        const [k, label, opts] = st.ask[j];
        return `<h4>${label}</h4>${opts ? opts.map((o) => chip(k, o)).join("") : field(k, "Ответ клиента")}`;
      };
      if (i === 1) return `${phrase(0)}${ask(0)}${phrase(1)}${phrase(2)}${ask(1)}${phrase(3)}${ask(2)}${field("why", "Почему такая оценка")}`;
      if (i === 2) return `${phrase(0)}${ask(0)}${phrase(1)}${ask(1)}${phrase(2)}`;
      if (i === 3) return `${phrase(0)}${ask(0)}${phrase(1)}${ask(1)}${ask(2)}`;
      if (i === 4) return `${phrase(0)}${ask(0)}${phrase(1)}${ask(1)}${priceCalculator()}`;
      if (i === 5) return `${phrase(0)}${ask(0)}${phrase(1)}${phrase(2)}${phrase(3)}${phrase(4)}`;
      if (i === 6) return `${phrase(0)}${ask(0)}${phrase(1)}${phrase(2)}${phrase(3)}${phrase(4)}${ask(1)}`;
      return phrases(st, i) + st.ask.map((_, j) => ask(j)).join("");
    };
    const screen = (i) => {
      if (i === last) return `<h3>Завершение звонка</h3><p>Проверьте ответы и отметки: ✓ — фраза произнесена, ○ — не отмечена.</p><pre>${escapeHtml(summary())}</pre>
        <button class="main" data-a="copy">Скопировать итог</button><button data-a="reset">Новый звонок</button>`;
      const st = GUIDE_STEPS[i];
      return `<h3>${i + 1}. ${st.t}</h3>${stageFlow(i)}
        ${field("note" + i, "Заметка")}`;
    };
    const objectionPanel = () => {
      if (!open || !s.help) return "";
      const choices = Object.entries(GUIDE_OBJECTIONS).map(([key, item]) =>
        `<button class="c objection-choice ${s.objection === key ? "on" : ""}" data-k="objection" data-v="${escapeHtml(key)}" title="${escapeHtml(key)}">${escapeHtml(item.label)}</button>`
      ).join("");
      const item = GUIDE_OBJECTIONS[s.objection];
      let content = item
        ? `<div class="objection-body"><p class="branch-response">${escapeHtml(item.response)}</p>
            ${item.followup ? `<button data-a="objection-followup">${s.objectionFollowup ? "Скрыть дополнительный ответ" : "Если клиент продолжает отказываться"}</button>${s.objectionFollowup ? `<p class="branch-response">${escapeHtml(item.followup)}</p>` : ""}` : ""}</div>`
        : `<div class="objection-body"><p class="objection-hint">Выберите короткую формулировку возражения — здесь появится полный ответ менеджера.</p></div>`;
      return `<aside class="objection-drawer"><header class="objection-head"><h4>Возражения клиента</h4><button data-a="help-close" aria-label="Закрыть">✕</button></header><div class="objection-list">${choices}</div>${content}</aside>`;
    };
    const render = () => {
      const i = s.i || 0;
      root.innerHTML = `<style>
        :host{--bg:#fff;--fg:#202433;--mut:#f0f1f5;--btn:#eeeef4;--ac:#6d5bd0;--line:#dfe2e9;--soft:#eceef3;--edge:#e4e6ed;--field:#fff;--dim:#707789;--sum:#f5f5f9;--total:#e9e5ff;--totalfg:#5543b8;--price:#d9d4f4;color-scheme:light}
        :host([data-theme="dark"]){--bg:#1d1f27;--fg:#e8e9ef;--mut:#2b2e3a;--btn:#2f3240;--line:#3d404d;--soft:#30333f;--edge:#383b47;--field:#242630;--dim:#9ca2b3;--sum:#242630;--total:#342d50;--totalfg:#c9bcff;--price:#4b4370;color-scheme:dark}
        *{box-sizing:border-box;font:14px/1.45 system-ui,Arial,sans-serif;color:var(--fg)}
        button{background:var(--btn);border:0;border-radius:8px;padding:7px 10px;margin:2px;cursor:pointer}
        .c{background:var(--mut)}
        .on,.main,#fab{background:var(--ac)!important;color:#fff!important}#fab{position:fixed;left:16px;bottom:16px;padding:8px 13px;box-shadow:0 5px 24px #17204433}
        section{position:fixed;left:12px;bottom:64px;width:min(480px,calc(100vw - 24px));max-height:calc(100vh - 80px);display:flex;flex-direction:column;background:var(--bg);border:1px solid var(--edge);border-radius:16px;box-shadow:0 5px 24px #17204430;overflow:hidden}
        section[hidden]{display:none}nav,footer{display:flex;gap:5px;padding:10px 12px}nav{border-bottom:1px solid var(--soft)}
        nav button{flex:1;margin:0;padding:6px 0;border-radius:7px;background:var(--mut);color:var(--dim)}
        nav button.done{background:var(--mut);box-shadow:none}nav button.partial{box-shadow:inset 0 -3px #d69a32}nav button.on{color:#fff}
        main{overflow:auto;padding:15px}footer{justify-content:space-between;border-top:1px solid var(--soft);padding:10px 14px}footer button{margin:0;padding:8px 13px}
        footer [data-a="theme"]{margin-right:auto;display:flex;align-items:center;padding:8px 10px}footer [data-a="theme"] svg{width:20px;height:20px}
        .objection-drawer{position:fixed;z-index:2;left:calc(12px + min(480px, calc(100vw - 24px)) + 12px);bottom:64px;width:min(420px,calc(100vw - 520px));max-height:calc(100vh - 80px);display:flex;flex-direction:column;background:var(--bg);border:1px solid var(--edge);border-radius:16px;box-shadow:0 5px 24px #17204430;overflow:hidden}
        .objection-head{display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid var(--soft)}.objection-head h4{margin:0;font-size:15px;font-weight:700}.objection-head button{margin:0}
        .objection-list{display:grid;grid-template-columns:1fr 1fr;gap:6px;padding:10px 12px;overflow:auto;max-height:42%;border-bottom:1px solid var(--soft)}.objection-choice{margin:0;text-align:left;white-space:normal;line-height:1.25;min-height:36px;font-size:12px}.objection-body{overflow:auto;padding:12px 15px}
        @media(max-width:900px){.objection-drawer{left:auto;right:12px;width:min(420px,calc(100vw - 24px));z-index:4}}
        @media(max-width:520px){.objection-choice{font-size:11px;padding:6px}}
        h3{margin:0 0 12px;font-weight:700;font-size:17px}h4{margin:12px 0 6px;font-weight:650}
        p{color:var(--dim);font-size:12px;margin:9px 0}
        .branch-response,.objection-hint{color:var(--fg);background:var(--mut);border-radius:9px;padding:10px;font-size:14px;line-height:1.5;margin:0 0 8px}
        input,select{width:100%;min-width:0;margin:4px 0;padding:10px;border:1px solid var(--line);border-radius:8px;background:var(--field)}input::placeholder{color:var(--dim);opacity:1}
        input:focus-visible,select:focus-visible,button:focus-visible{outline:2px solid var(--ac);outline-offset:1px}
        .row{display:flex;gap:6px}pre{white-space:pre-wrap;max-height:300px;overflow:auto;background:var(--sum);padding:12px;border-radius:9px;font-size:12px}
        .phrase{display:flex;align-items:flex-start;gap:9px;padding:10px;margin:7px 0;border-radius:9px;background:#fff8e8;border:1px solid #e7c978;cursor:pointer}
        .phrase input{width:17px;height:17px;flex:0 0 17px;margin:2px 0 0;padding:0;accent-color:#6d5bd0}
        .phrase.checked{background:#eaf7ed;border-color:#a8d7b1;opacity:.72}.phrase.checked span{text-decoration:line-through}
        .phrase-special{border:2px solid #6d5bd0;background:#f0edff;padding:13px}.phrase-special span{font-weight:700}
        :host([data-theme="dark"]) .phrase{background:#37313a;border-color:#9c8145}
        :host([data-theme="dark"]) .phrase.checked{background:#243a30;border-color:#4d8664}
        :host([data-theme="dark"]) .phrase-special{background:#342d50;border-color:#9a86ff}
        .cmp-drawer{z-index:5}.cmp-body{overflow:auto;padding:12px 15px}.cmp-body .calc-grid{margin-top:8px}.cmp-body h4{font-weight:700;margin:12px 0 4px}.cmp-table{width:100%;border-collapse:collapse}.cmp-verdict{margin:8px 0 0;padding:9px;border-radius:8px;background:var(--total)}.cmp-verdict b{font-weight:700}
        .price-box{margin:12px 0;padding:12px;border:1px solid var(--price);border-radius:12px}.price-box h4{font-size:15px;font-weight:700;margin:0 0 10px}
        .premium-switch{display:flex;align-items:center;gap:8px;margin:0 0 10px;font-size:13px;font-weight:700;cursor:pointer}
        .premium-switch input{appearance:none;position:relative;width:38px;height:22px;flex:0 0 38px;margin:0;padding:0;border:0;border-radius:11px;background:var(--line);cursor:pointer;transition:background .2s}
        .premium-switch input::after{content:"";position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;transition:transform .2s}
        .premium-switch input:checked{background:var(--ac)}.premium-switch input:checked::after{transform:translateX(16px)}
        .calc-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}.calc-grid label{font-size:11px;font-weight:650;color:var(--dim)}.calc-grid select,.calc-grid input{font-size:13px;padding:8px;margin:4px 0 0}
        .calc-result{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px;margin-top:10px}.calc-result>div{padding:9px;border-radius:8px;background:var(--mut)}.calc-result small{display:block;font-size:11px;color:var(--dim)}.calc-result strong{display:block;font-size:16px;font-weight:700}
        .calc-result .calc-total{grid-column:1/-1;background:var(--total)}.calc-result .calc-total strong{font-size:24px;color:var(--totalfg)}
        summary{cursor:pointer;margin-top:9px;font-size:12px;color:var(--dim)}td,th{padding:3px 8px 3px 0;text-align:left;font-size:12px}
      </style><button id="fab">📞 Звонок</button>
      <section ${open ? "" : "hidden"}>
        <nav>${GUIDE_STEPS.map((st, j) => `<button data-go="${j}" title="${st.t}" class="${j === i ? "on" : status(st,j)}" aria-label="${j+1}. ${st.t}">${j !== i && status(st,j) === "done" ? "✓" : j + 1}</button>`).join("")}</nav>
        <main>${screen(i)}</main>
        <footer><button data-go="${Math.max(i - 1, 0)}">←</button>
          <button data-a="theme" title="Сменить тему" aria-label="Сменить тему"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M21.752 15.002A9.72 9.72 0 0 1 18 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 0 0 3 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 0 0 9.002-5.998Z"/></svg></button>
          ${i < last ? `<button class="main" data-a="next">${i < last - 1 && missing(GUIDE_STEPS[i]).length ? "Пропустить →" : "Дальше →"}</button>` : "<span></span>"}</footer>
      </section>${objectionPanel()}${comparePanel()}`;
    };
    // Re-render without losing the scroll position.
    const refresh = () => {
      const y = root.querySelector("main")?.scrollTop || 0, cy = root.querySelector(".cmp-body")?.scrollTop || 0;
      const ratesOpen = root.querySelector(".rate-details")?.open;
      render();
      if (ratesOpen) root.querySelector(".rate-details")?.setAttribute("open", "");
      root.querySelector("main").scrollTop = y;
      const body = root.querySelector(".cmp-body");
      if (body) body.scrollTop = cy;
    };
    const updateCompare = () => { const out = root.querySelector(".cmp-out"); if (out) out.innerHTML = cmpResult(); };

    root.addEventListener("input", (e) => {
      if (e.target.type === "checkbox") return; // обрабатываются в "change"
      const { k, c } = e.target.dataset;
      if (c && e.target.tagName !== "SELECT") { s.cmp[c] = e.target.value; save(); updateCompare(); return; }
      if (!k || e.target.tagName === "SELECT") return;
      s[k] = e.target.value;
      if (k === "priceType" || k === "priceMonth" || k === "priceMonths" || k === "priceFrequency" || k === "priceMinutes" || k === "avitoGroup") {
        save(); refresh(); return;
      }
      save();
      if (k === "priceManualSessions") {
        root.querySelector(".calc-result").innerHTML = calcResults(calcPrice());
        updateCompare();
        return;
      }
      // Text fields are not re-rendered, so update the numbers and the button in place.
      root.querySelectorAll("p[data-raw]").forEach((p) => (p.textContent = fill(p.dataset.raw)));
      const next = root.querySelector('[data-a="next"]');
      if (next && s.i !== last - 1) next.textContent = missing(GUIDE_STEPS[s.i || 0]).length ? "Пропустить →" : "Дальше →";
    });
    root.addEventListener("change", (e) => {
      const phrase = e.target.dataset.phrase;
      if (phrase) {
        s.sayDone = { ...(s.sayDone || {}), [phrase]: !!e.target.checked };
        save();
        const label = e.target.closest(".phrase");
        if (label) { label.classList.toggle("checked", !!e.target.checked); label.classList.toggle("unchecked", !e.target.checked); }
        return;
      }
      const { k: key, c: cmpKey } = e.target.dataset;
      if (key === "premium" || cmpKey === "premium") {
        if (cmpKey) s.cmp.premium = e.target.checked;
        else s.premium = e.target.checked;
        save(); refresh(); return;
      }
      if (e.target.dataset.c && e.target.tagName === "SELECT") { s.cmp[e.target.dataset.c] = e.target.value; save(); refresh(); return; }
      const k = e.target.dataset.k;
      if (k && ["priceType", "priceMonth", "priceMonths", "priceFrequency", "priceMinutes", "avitoGroup"].includes(k)) {
        s[k] = e.target.value;
        save(); refresh();
      }
    });
    root.addEventListener("click", async (e) => {
      const el = e.target.closest("button");
      if (!el) return;
      const { a, go, k, v } = el.dataset;
      const i = s.i || 0;
      if (a === "theme") {
        savedTheme = host.dataset.theme === "dark" ? "light" : "dark";
        applyTheme();
        await GM_setValue("call_theme", savedTheme);
        return;
      }
      if (el.id === "fab") open = !open;
      else if (go !== undefined) s.i = Number(go);
      else if (a === "next") { s.passed = { ...s.passed, [i]: true }; s.i = i + 1; }
      else if (a === "help") { s.help = !s.help; if (s.help) s.cmpOpen = false; }
      else if (a === "cmp-toggle") { s.cmpOpen = !s.cmpOpen; if (s.cmpOpen) { s.help = false; s.cmp = s.cmp || cmpCopy(); } }
      else if (a === "cmp-copy") s.cmp = cmpCopy();
      else if (a === "help-close") s.help = false;
      else if (a === "objection-followup") s.objectionFollowup = !s.objectionFollowup;
      else if (k) {
        const cur = [].concat(s[k] || []);
        if (["days", "subj"].includes(k)) s[k] = cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v];
        else s[k] = cur.includes(v) ? "" : v;
        if (k === "objection") s.objectionFollowup = false;
      } else if (a === "copy") {
        await copyToClipboard(summary()); el.textContent = "Скопировано ✓"; return;
      } else if (a === "reset") {
        if (el.textContent !== "Точно сбросить?") { el.textContent = "Точно сбросить?"; return; }
        s = {};
      }
      save();
      if (go !== undefined || a === "next") render(); else refresh();
    });
    render();
  }

  let mountedId = null;

  // Если открыли другого ученика без перезагрузки страницы, пересоздаём окно с его данными.
  async function syncWithPupil() {
    const id = getCurrentPupilId();
    if (id === mountedId) return;
    mountedId = id;
    document.querySelector("pa-call-guide")?.remove();
    await mountCallGuide();
  }

  async function initialize() {
    currentTheme = detectPaymentAppTheme();
    await syncWithPupil();
    setInterval(syncWithPupil, 500);
  }

  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", initialize, { once: true });
  else initialize();
})();
