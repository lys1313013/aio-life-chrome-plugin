/* Each type shares one category tree across its own units, including mixed saved orders. */
function createCategoryField(el, config, onChange) {
  'use strict';
  const {key, title, fetchTree, preview} = config;
  let request, catalog;
  function readTree(rows) {
    const byId = new Map();
    function read(row, parent) {
      if (typeof row?.id !== 'string' || !/^\d+$/.test(row.id) || byId.has(row.id) ||
          typeof row.name !== 'string' || !row.name.trim() ||
          (row.children != null && (!Array.isArray(row.children) || (parent && row.children.length)))) {
        throw new Error(title + '数据异常');
      }
      const path = parent ? parent.name + ' / ' + row.name : row.name;
      const item = {id: row.id, name: row.name, path, group: parent?.id || row.id,
        image: preview?.(row, !parent)};
      byId.set(item.id, item);
      return item;
    }
    if (!Array.isArray(rows)) throw new Error(title + '数据异常');
    const groups = rows.map(row => {
      const root = read(row);
      return {root, children: (row.children || []).map(child => read(child, root))};
    });
    return {groups, byId};
  }
  function load() {
    if (!request) request = fetchTree().then(readTree).then(tree => {
      catalog = tree;
      // A retry can restore the labels of several saved items at once.
      document.querySelectorAll(`.category-trigger[data-field="${key}"]`).forEach(updateLabel);
      return tree;
    }).catch(error => { request = null; throw error; });
    return request;
  }
  const icon = item => item?.image ? el('img', {src: item.image, alt: '', draggable: false}) : null;
  function updateLabel(button) {
    const id = button.value;
    const item = catalog?.byId.get(id);
    const label = item?.path || (id ? (catalog ? '原分类已不可用' : '原分类待加载') : '未分类');
    button.replaceChildren(...[icon(item), el('span', {}, label)].filter(Boolean));
    button.setAttribute('aria-label', title + '，' + label);
  }
  function open(trigger, target) {
    const dialog = el('dialog', {class: 'category-dialog', 'aria-label': '选择' + title});
    const search = el('input', {type: 'search', placeholder: '搜索分类', 'aria-label': '搜索分类', disabled: true});
    const body = el('div', {class: 'category-body'});
    const current = el('span', {class: 'category-current'});
    function select(id) {
      if (!trigger.isConnected) return dialog.close();
      target[key] = target[key] === id ? '' : id;
      trigger.value = target[key];
      updateLabel(trigger);
      onChange();
      dialog.close();
    }
    dialog.append(el('header', {}, el('h2', {}, title), current,
      el('button', {type: 'button', class: 'category-close', 'aria-label': '关闭分类选择', onclick: () => dialog.close()}, '×')),
      el('div', {class: 'category-controls'}, search,
        el('button', {type: 'button', class: 'quiet', onclick: () => select('')}, '未分类')), body);
    dialog.addEventListener('close', () => { dialog.remove(); trigger.focus(); });
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const bounds = dialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right ||
          event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
    });
    document.body.append(dialog);
    dialog.showModal();

    function choice(item, heading, fullPath = false) {
      const button = el('button', {type: 'button', class: heading ? 'category-root' : 'category-choice',
        'aria-label': item.path, 'aria-pressed': String(item.id === target[key]), onclick: () => select(item.id)},
        icon(item), el('span', {}, fullPath ? item.path : item.name));
      if (heading) button.append(el('small', {}, '仅选此类'));
      if (fullPath || item.name.length > 8) button.classList.add('category-long');
      return button;
    }
    function show() {
      const query = search.value.trim().toLowerCase();
      const {groups, byId} = catalog;
      const selected = byId.get(target[key]);
      current.textContent = selected?.path || (target[key] ? '原分类已不可用' : '未分类');
      const flat = groups.every(group => !group.children.length);
      const browsing = !query && !flat && groups.length > 1;
      const nav = el('nav', {'aria-label': title + '导航'});
      const list = el('div', {class: 'category-list' + (flat ? ' category-grid' : '')});
      body.replaceChildren(list);
      if (browsing) body.prepend(nav);
      const sections = [], links = [];
      function activate(index) {
        links.forEach((link, i) => link.setAttribute('aria-current', String(i === index)));
        const link = links[index];
        if (link.offsetTop < nav.scrollTop) nav.scrollTop = link.offsetTop;
        else if (link.offsetTop + link.offsetHeight > nav.scrollTop + nav.clientHeight)
          nav.scrollTop = link.offsetTop + link.offsetHeight - nav.clientHeight;
      }
      let start = 0;
      for (const {root, children} of groups) {
        const rootMatches = root.name.toLowerCase().includes(query);
        const matches = rootMatches ? children : children.filter(item => item.path.toLowerCase().includes(query));
        if (!rootMatches && !matches.length) continue;
        if (flat) { list.append(choice(root, false)); continue; }
        const section = el('section', {class: 'category-grid', role: 'group', 'aria-label': root.name});
        const single = !rootMatches && matches.length === 1;
        if (!single) section.append(choice(root, true));
        for (const item of matches) section.append(choice(item, false, single));
        list.append(section);
        if (browsing) {
          const index = sections.length;
          if (root.id === selected?.group) start = index;
          const link = el('button', {type: 'button', onclick: () => {
            list.scrollTop = section.offsetTop;
            activate(index);
          }}, root.name);
          nav.append(link);
          links.push(link);
          sections.push(section);
        }
      }
      if (!list.childElementCount) list.append(el('p', {role: 'status'}, query ? '没有匹配的分类' : '暂无分类'));
      if (!browsing) return;
      list.scrollTop = sections[start].offsetTop;
      activate(start);
      list.addEventListener('scroll', () => {
        let index = 0;
        while (index + 1 < sections.length && sections[index + 1].offsetTop <= list.scrollTop + 1) index++;
        activate(index);
      });
    }
    async function populate() {
      body.replaceChildren(el('p', {role: 'status'}, '正在读取' + title + '…'));
      try {
        await load();
        if (!dialog.open) return;
        show();
        search.disabled = false;
        search.focus();
      } catch (error) {
        if (!dialog.open) return;
        const detail = /插件没有此接口权限|不支持的接口/.test(error.message)
          ? '当前服务未开放插件读取' + title + '的权限，请更新后端和插件。' : error.message;
        body.replaceChildren(el('div', {class: 'category-error'}, el('p', {role: 'alert'}, '分类加载失败，' + detail),
          el('button', {type: 'button', onclick: populate}, '重试')));
      }
    }
    search.addEventListener('input', show);
    populate();
  }
  return target => {
    const trigger = el('button', {type: 'button', class: 'category-trigger', value: target[key] || '',
      'aria-haspopup': 'dialog', onclick: () => open(trigger, target)});
    trigger.dataset.field = key;
    updateLabel(trigger);
    if (target[key] && !catalog) load().catch(() => {
      if (trigger.isConnected) trigger.textContent = '原分类加载失败，点击重试';
    });
    return el('div', {class: 'field'}, el('span', {}, title), trigger);
  };
}
