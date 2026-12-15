const { pinyin } = require('pinyin-pro');

// 在主进程预计算一次索引，输入时只做本地字符串匹配。
function createCompanySearchEntries(companies) {
  return (Array.isArray(companies) ? companies : []).filter(company =>
    company && (typeof company.unique_id === 'string' || typeof company.unique_id === 'number') &&
    String(company.unique_id).trim() && (company.name || company.abbreviation)
  ).map(company => {
    const name = String(company.name || '');
    const abbreviation = String(company.abbreviation || '');
    const searchKeys = [...new Set([name, abbreviation].filter(Boolean).flatMap(text => [
      text,
      pinyin(text, { toneType: 'none', type: 'array' }).join(''),
      pinyin(text, { pattern: 'first', toneType: 'none', type: 'array' }).join('')
    ]).map(text => text.toLowerCase().replace(/\s+/g, '')))];
    return { unique_id: company.unique_id, name, abbreviation, logo: String(company.logo || ''), searchKeys };
  });
}

// 此函数会序列化后在菜单窗口执行，依赖均在函数内声明或通过参数传入。
function initializeCompanyMenu(companies, currentUniqueId) {
  const { ipcRenderer } = require('electron');
  const search = document.getElementById('company-search');
  const clear = document.getElementById('clear-search');
  const list = document.getElementById('company-list');
  const empty = document.getElementById('empty-state');
  const count = document.getElementById('result-count');
  let visibleCompanies = [];
  let highlightedIndex = -1;
  let composing = false;
  let selecting = false;

  function selectCompany(company) {
    if (!company || selecting) return;
    selecting = true;
    ipcRenderer.send('company-selected', company.unique_id);
  }

  function highlight(index, scroll = false) {
    if (index === highlightedIndex && !scroll) return;
    highlightedIndex = index;
    Array.from(list.children).forEach((item, itemIndex) => {
      item.classList.toggle('highlighted', itemIndex === index);
      item.setAttribute('aria-selected', String(itemIndex === index));
    });
    const item = list.children[index];
    if (item) {
      search.setAttribute('aria-activedescendant', item.id);
      if (scroll) item.scrollIntoView({ block: 'nearest' });
    } else {
      search.removeAttribute('aria-activedescendant');
    }
  }

  function renderCompanies() {
    const keyword = search.value.toLowerCase().replace(/\s+/g, '');
    visibleCompanies = companies.filter(company => !keyword || company.searchKeys.some(key => key.includes(keyword)));
    clear.hidden = !search.value;
    count.textContent = keyword
      ? '找到 ' + visibleCompanies.length + ' / ' + companies.length + ' 家公司'
      : '共 ' + companies.length + ' 家公司';
    empty.hidden = visibleCompanies.length > 0;
    list.hidden = visibleCompanies.length === 0;
    empty.textContent = companies.length ? '未找到相关公司，请尝试其他关键词' : '暂无可切换的公司';
    list.replaceChildren();
    const fragment = document.createDocumentFragment();
    visibleCompanies.forEach((company, index) => {
      const current = String(company.unique_id) === String(currentUniqueId);
      const displayName = company.abbreviation || company.name;
      const item = document.createElement('div');
      item.id = 'company-option-' + index;
      item.className = 'menu-item' + (current ? ' active' : '');
      item.setAttribute('role', 'option');
      item.title = company.name || displayName;
      const logo = document.createElement('div');
      logo.className = 'company-logo';
      logo.textContent = displayName.charAt(0);
      if (/^https?:\/\//i.test(company.logo)) {
        const image = document.createElement('img');
        image.alt = '';
        image.src = company.logo;
        image.addEventListener('error', () => { logo.textContent = displayName.charAt(0); });
        logo.replaceChildren(image);
      }
      const text = document.createElement('div');
      text.className = 'company-text';
      const name = document.createElement('div');
      name.className = 'company-name';
      name.textContent = displayName;
      text.appendChild(name);
      if (company.name && company.name !== displayName) {
        const fullName = document.createElement('div');
        fullName.className = 'company-full-name';
        fullName.textContent = company.name;
        text.appendChild(fullName);
      }
      const check = document.createElement('span');
      check.className = 'check-icon';
      check.textContent = current ? '✓' : '';
      check.setAttribute('aria-label', current ? '当前公司' : '');
      item.append(logo, text, check);
      item.addEventListener('mousemove', () => highlight(index));
      // 保持搜索框焦点，列表滚动/鼠标选择后仍可直接继续输入。
      item.addEventListener('mousedown', event => event.preventDefault());
      item.addEventListener('click', () => selectCompany(company));
      fragment.appendChild(item);
    });
    list.appendChild(fragment);
    list.scrollTop = 0;
    const currentIndex = visibleCompanies.findIndex(company => String(company.unique_id) === String(currentUniqueId));
    highlight(visibleCompanies.length ? (keyword ? 0 : Math.max(0, currentIndex)) : -1, true);
  }

  search.addEventListener('compositionstart', () => { composing = true; });
  search.addEventListener('compositionend', () => {
    composing = false;
    renderCompanies();
  });
  search.addEventListener('input', () => {
    if (!composing) renderCompanies();
  });
  clear.addEventListener('click', () => {
    search.value = '';
    renderCompanies();
    search.focus();
  });
  document.addEventListener('keydown', event => {
    // 中文输入法的选词回车、方向键和 Esc 不能触发公司切换/关窗。
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      ipcRenderer.send('company-menu-close');
    } else if (event.target === search && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      if (!visibleCompanies.length) return;
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      highlight((highlightedIndex + direction + visibleCompanies.length) % visibleCompanies.length, true);
    } else if (event.target === search && event.key === 'Enter') {
      event.preventDefault();
      selectCompany(visibleCompanies[highlightedIndex]);
    }
  });
  renderCompanies();
  search.focus();
  window.addEventListener('focus', () => search.focus());
}

function buildCompanyMenuHtml(companies, currentUniqueId) {
  // 数据只作为 JSON 传入，避免公司名称中的 HTML/脚本影响菜单。
  const serialize = value => JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <title>切换公司</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    [hidden] { display: none !important; }
    html, body { height: 100%; overflow: hidden; background: transparent; }
    body { padding: 4px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; color: #303133; }
    .menu { height: 100%; display: flex; flex-direction: column; background: #fff; border: 1px solid #ebeef5; border-radius: 10px; overflow: hidden; box-shadow: 0 2px 4px #00000014; }
    .search-header { flex-shrink: 0; padding: 14px 12px 10px; border-bottom: 1px solid #f0f0f0; }
    .search-box { display: flex; align-items: center; gap: 8px; padding: 0 10px; height: 36px; border: 1px solid #dcdfe6; border-radius: 6px; background: #fafafa; }
    .search-box:focus-within { border-color: #ff8c00; background: #fff; box-shadow: 0 0 0 2px #ff8c0014; }
    .search-icon { width: 16px; height: 16px; flex-shrink: 0; color: #909399; }
    #company-search { width: 100%; min-width: 0; border: 0; outline: 0; background: transparent; font: inherit; font-size: 13px; }
    #company-search::placeholder { color: #909399; }
    #clear-search { flex-shrink: 0; border: 0; border-radius: 4px; background: transparent; color: #909399; cursor: pointer; width: 22px; height: 24px; font-size: 18px; }
    #clear-search:hover, #clear-search:focus-visible { background: #eee; color: #606266; }
    #result-count { margin-top: 8px; font-size: 12px; color: #909399; }
    #company-list { flex: 1; min-height: 0; overflow-y: auto; padding: 4px 0; }
    .menu-item { display: flex; align-items: center; min-height: 56px; padding: 10px 12px; cursor: pointer; }
    .menu-item.active { background: #fff7ed; }
    .menu-item.highlighted { background: #f5f7fa; box-shadow: inset 3px 0 #ff8c00; }
    .company-logo { display: flex; align-items: center; justify-content: center; width: 30px; height: 30px; flex-shrink: 0; margin-right: 10px; border-radius: 6px; overflow: hidden; background: #f0f2f5; color: #909399; font-size: 14px; }
    .company-logo img { width: 100%; height: 100%; object-fit: cover; }
    .active .company-logo { background: #ff8c00; color: #fff; }
    .company-text { flex: 1; min-width: 0; }
    .company-name { font-size: 14px; line-height: 20px; overflow-wrap: anywhere; }
    .active .company-name { color: #e67e00; font-weight: 500; }
    .company-full-name { font-size: 12px; line-height: 18px; color: #909399; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
    .check-icon { width: 16px; flex-shrink: 0; margin-left: 8px; color: #ff8c00; }
    #empty-state { flex: 1; display: flex; align-items: center; justify-content: center; padding: 24px 12px; text-align: center; font-size: 13px; color: #909399; }
    .keyboard-hint { flex-shrink: 0; padding: 8px 12px; border-top: 1px solid #f0f0f0; color: #909399; font-size: 12px; }
  </style>
</head>
<body>
  <div class="menu">
    <div class="search-header">
      <div class="search-box">
        <svg class="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></svg>
        <input id="company-search" type="text" placeholder="搜索名称、简称或拼音首字母" aria-label="搜索公司名称、简称或拼音首字母" role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="company-list" autocomplete="off" spellcheck="false" autofocus>
        <button id="clear-search" type="button" aria-label="清空搜索" title="清空搜索" hidden>×</button>
      </div>
      <div id="result-count" role="status" aria-live="polite"></div>
    </div>
    <div id="company-list" role="listbox" aria-label="公司列表"></div>
    <div id="empty-state" role="status" hidden></div>
    <div class="keyboard-hint">↑ ↓ 选择　Enter 切换　Esc 关闭</div>
  </div>
  <script>(${initializeCompanyMenu.toString()})(${serialize(companies)}, ${serialize(currentUniqueId ?? '')});</script>
</body>
</html>`;
}

module.exports = { createCompanySearchEntries, buildCompanyMenuHtml };
