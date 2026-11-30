(function () {
  'use strict';

  var SELECTION_KEY = 'dikadoCheckoutSelection';
  var RESTORE_KEY = 'dikadoCheckoutRestore';
  var VOUCHER_RECHECK_MESSAGE = 'Voucher akan dicek kembali saat checkout.';
  var VOUCHER_INVALID_MESSAGE = 'Voucher tidak dapat digunakan karena produk yang dipilih atau minimum pembelian tidak lagi memenuhi syarat. Periksa total terbaru lalu tekan Checkout kembali.';
  var selected = null;
  var selectionLines = [];
  var initialized = false;
  var syncing = false;
  var prepared = false;
  var operation = Promise.resolve();
  var busy = false;
  var voucherNeedsRevalidation = false;
  var checkoutValidationActive = false;

  function rootPath() { return (window.Shopify && Shopify.routes && Shopify.routes.root) || '/'; }
  function checkoutPath() {
    var path = window.location.pathname;
    return path === '/pages/checkout-dikado' || path === '/pages/custom-chekout' || path === '/checkout' || path.indexOf('/checkouts/') === 0;
  }
  function goToPrecheckout() { window.location.assign(window.DikadoPrecheckoutUrl || rootPath() + 'pages/checkout-dikado'); }

  async function request(path, options) {
    var response = await fetch(rootPath() + path, options);
    var data = await response.json();
    if (!response.ok || data.errors) throw new Error(data.description || data.message || 'Cart request failed.');
    return data;
  }
  function getCart() { return request('cart.js', { credentials: 'same-origin', headers: { Accept: 'application/json' } }); }
  function post(path, body) {
    return request(path, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
  }
  function updateCart(body) { return post('cart/' + 'update.js', body); }

  function setBusy(value) {
    busy = value;
    if (document.documentElement) document.documentElement.toggleAttribute('data-cart-transaction-active', value);
    document.querySelectorAll('[data-cart-checkout-line], cart-discount-component button, [name="checkout"]').forEach(function (node) {
      node.disabled = value || (node.name === 'checkout' && !hasSelection());
      node.setAttribute('aria-busy', value ? 'true' : 'false');
      if (node.name === 'checkout') node.toggleAttribute('data-voucher-checkout-loading', value && checkoutValidationActive);
    });
  }
  function locked(task) {
    var next = operation.catch(function () {}).then(async function () {
      setBusy(true);
      try { return await task(); } finally { setBusy(false); }
    });
    operation = next;
    return next;
  }

  function sortedProperties(properties) {
    var result = {};
    Object.keys(properties || {}).sort().forEach(function (key) { result[key] = properties[key]; });
    return result;
  }
  function sellingPlan(item) {
    return item.selling_plan || (item.selling_plan_allocation && item.selling_plan_allocation.selling_plan && item.selling_plan_allocation.selling_plan.id) || null;
  }
  function itemIdentity(item) {
    var props = item.properties || {};
    return JSON.stringify([String(item.variant_id || item.id || ''), String(sellingPlan(item) || ''), String(props._design_id || ''), String(props._dikado_photo_upload_id || ''), String(props._hamper_id || ''), JSON.stringify(sortedProperties(props))]);
  }
  function inputDescriptor(input) {
    return {
      key: String(input.value),
      line: Number(input.dataset.cartLine || (input.closest('[data-line]') && input.closest('[data-line]').dataset.line) || 0),
      variantId: String(input.dataset.variantId || ''),
      identity: JSON.stringify([String(input.dataset.variantId || ''), String(input.dataset.sellingPlanId || ''), String(input.dataset.designId || ''), String(input.dataset.photoUploadId || ''), String(input.dataset.hamperId || ''), String(input.dataset.stableProperties || '')])
    };
  }
  function visibleLines() {
    var result = new Map();
    document.querySelectorAll('[data-cart-checkout-line]').forEach(function (input) {
      var line = inputDescriptor(input);
      if (!result.has(line.key)) result.set(line.key, line);
    });
    return Array.from(result.values());
  }
  function readSelection() {
    if (selected !== null) return selected;
    try {
      var raw = sessionStorage.getItem(SELECTION_KEY);
      if (raw === null) return null;
      var data = JSON.parse(raw);
      if (Array.isArray(data)) {
        selected = new Set(data.map(String));
        selectionLines = [];
      } else {
        selectionLines = Array.isArray(data.lines) ? data.lines : [];
        selected = new Set(selectionLines.filter(function (line) { return line.selected; }).map(function (line) { return String(line.key); }));
      }
    } catch (_) { selected = null; selectionLines = []; }
    return selected;
  }
  function writeSelection() {
    try { sessionStorage.setItem(SELECTION_KEY, JSON.stringify({ version: 3, lines: selectionLines })); } catch (_) {}
  }
  function findMatch(previous, current, used) {
    var direct = previous.findIndex(function (line, index) { return !used.has(index) && String(line.key) === current.key; });
    if (direct !== -1) return direct;
    var best = -1;
    var distance = Infinity;
    previous.forEach(function (line, index) {
      if (used.has(index) || line.identity !== current.identity) return;
      var candidate = Math.abs(Number(line.line || 0) - current.line);
      if (candidate < distance) { best = index; distance = candidate; }
    });
    if (best === -1 && initialized) {
      best = previous.findIndex(function (line, index) {
        return !used.has(index) && Number(line.line) === current.line && String(line.variantId || '') === current.variantId;
      });
    }
    return best;
  }
  function initializeSelection() {
    var stored = readSelection();
    var current = visibleLines();
    if (!current.length) { syncInputs(); return; }
    if (stored === null) {
      selectionLines = current.map(function (line) { return Object.assign({}, line, { selected: true }); });
    } else if (!selectionLines.length) {
      selectionLines = current.map(function (line) { return Object.assign({}, line, { selected: stored.has(line.key) }); });
    } else {
      var previous = selectionLines;
      var used = new Set();
      selectionLines = current.map(function (line) {
        var index = findMatch(previous, line, used);
        if (index === -1) return Object.assign({}, line, { selected: true });
        used.add(index);
        return Object.assign({}, line, { selected: Boolean(previous[index].selected) });
      });
    }
    selected = new Set(selectionLines.filter(function (line) { return line.selected; }).map(function (line) { return line.key; }));
    initialized = true;
    writeSelection();
    syncInputs();
  }
  function selectionSnapshot() {
    readSelection();
    return selectionLines.map(function (line) { return Object.assign({}, line); });
  }
  function restoreSelectionSnapshot(snapshot) {
    if (!snapshot || !snapshot.length) return;
    var current = visibleLines();
    if (!current.length) return;
    var used = new Set();
    selectionLines = current.map(function (line) {
      var index = findMatch(snapshot, line, used);
      if (index === -1) return Object.assign({}, line, { selected: false });
      used.add(index);
      return Object.assign({}, line, { selected: Boolean(snapshot[index].selected) });
    });
    selected = new Set(selectionLines.filter(function (line) { return line.selected; }).map(function (line) { return line.key; }));
    writeSelection();
    syncInputs();
  }

  function isPrint(item) { return (item.properties || {})._item_type === 'print_fee'; }
  function isPackaging(item) { return (item.properties || {})._hamper_role === 'packaging'; }
  function isMain(item) { return !isPrint(item) && !isPackaging(item); }
  function selectedKeysForCart(cart) {
    readSelection();
    if (selected === null) return new Set(cart.items.filter(isMain).map(function (item) { return item.key; }));
    var used = new Set();
    var keys = new Set();
    var checkedLines = new Set(Array.from(document.querySelectorAll('[data-cart-checkout-line]:checked')).map(function (input) {
      var row = input.closest('[data-line]');
      return Number((input.dataset && input.dataset.cartLine) || (row && row.dataset.line) || 0);
    }).filter(Boolean));
    cart.items.forEach(function (item, itemIndex) {
      if (!isMain(item)) return;
      var index = selectionLines.findIndex(function (line, i) { return !used.has(i) && line.selected && line.key === item.key; });
      if (index === -1) {
        var identity = itemIdentity(item);
        index = selectionLines.findIndex(function (line, i) { return !used.has(i) && line.selected && line.identity === identity; });
      }
      if (index === -1) index = selectionLines.findIndex(function (line, i) { return !used.has(i) && line.selected && Number(line.line) === itemIndex + 1 && String(line.variantId) === String(item.variant_id); });
      if (index !== -1 || selected.has(item.key) || checkedLines.has(itemIndex + 1)) {
        if (index !== -1) used.add(index);
        keys.add(item.key);
      }
    });
    return keys;
  }
  function includedKeys(cart, withPackaging) {
    var mainKeys = selectedKeysForCart(cart);
    var mains = cart.items.filter(function (item) { return isMain(item) && mainKeys.has(item.key); });
    var designs = new Set(mains.map(function (item) { return (item.properties || {})._design_id; }).filter(Boolean));
    var hampers = new Set(mains.map(function (item) { return (item.properties || {})._hamper_id; }).filter(Boolean));
    var keep = new Set(mains.map(function (item) { return item.key; }));
    cart.items.forEach(function (item) {
      var props = item.properties || {};
      if (isPrint(item) && designs.has(props._design_id)) keep.add(item.key);
      if (withPackaging && isPackaging(item) && hampers.has(props._hamper_id)) keep.add(item.key);
    });
    return keep;
  }

  function serialize(item) {
    var result = { id: item.variant_id, variant_id: item.variant_id, quantity: item.quantity, properties: item.properties || {} };
    if (sellingPlan(item)) result.selling_plan = sellingPlan(item);
    return result;
  }
  function signature(item) { return JSON.stringify([Number(item.variant_id || item.id), Number(item.selling_plan || sellingPlan(item)) || null, sortedProperties(item.properties)]); }
  async function restoreItems(items) {
    if (!items || !items.length) return getCart();
    var cart = await getCart();
    var quantities = {};
    cart.items.forEach(function (item) { quantities[signature(item)] = (quantities[signature(item)] || 0) + item.quantity; });
    var additions = [];
    items.forEach(function (item) {
      var key = signature(item);
      var missing = Math.max(0, Number(item.quantity) - (quantities[key] || 0));
      if (!missing) return;
      var addition = { id: item.variant_id || item.id, quantity: missing, properties: item.properties || {} };
      if (item.selling_plan) addition.selling_plan = item.selling_plan;
      additions.push(addition);
      quantities[key] = (quantities[key] || 0) + missing;
    });
    if (additions.length) return post('cart/add.js', { items: additions });
    return cart;
  }
  async function reduceCart(cart, keep) {
    var removed = cart.items.filter(function (item) { return !keep.has(item.key); }).map(serialize);
    if (!removed.length) return { cart: cart, removed: [] };
    var updates = {};
    cart.items.forEach(function (item) { if (!keep.has(item.key)) updates[item.key] = 0; });
    return { cart: await updateCart({ updates: updates }), removed: removed };
  }
  function sectionIds() {
    return Array.from(new Set(Array.from(document.querySelectorAll('[data-section-id]')).map(function (node) { return node.dataset.sectionId; }).filter(Boolean)));
  }
  async function finalUpdate(code) {
    var body = { discount: code || '' };
    var sections = sectionIds();
    if (sections.length) { body.sections = sections; body.sections_url = window.location.pathname; }
    var cart = await updateCart(body);
    if (typeof CustomEvent !== 'undefined') document.dispatchEvent(new CustomEvent('dikado:cart-transaction-complete', { detail: cart }));
    return cart;
  }
  function activeCode(cart) {
    var active = (cart.discount_codes || []).find(function (code) { return code && code.code && code.applicable !== false; });
    if (active) return active.code;
    var pill = document.querySelector('.cart-discount__pill[data-discount-code]');
    return pill ? pill.dataset.discountCode : '';
  }
  function renderVoucherState() {
    document.querySelectorAll('[data-voucher-revalidation-note]').forEach(function (node) {
      node.hidden = !voucherNeedsRevalidation || !activeCode({ discount_codes: [] });
      node.textContent = VOUCHER_RECHECK_MESSAGE;
    });
  }
  function markVoucherForRevalidation() {
    if (!activeCode({ discount_codes: [] })) return;
    voucherNeedsRevalidation = true;
    renderVoucherState();
  }
  async function evaluate(code) {
    var selectionBeforeEvaluation = selectionSnapshot();
    var original = await getCart();
    var keep = includedKeys(original, false);
    if (!Array.from(keep).some(function (key) { return original.items.some(function (item) { return item.key === key && isMain(item); }); })) throw new Error('Pilih minimal satu produk untuk menggunakan voucher.');
    var reduced;
    try {
      reduced = await reduceCart(original, keep);
      var evaluated = await updateCart({ discount: code });
      var discount = (evaluated.discount_codes || []).find(function (entry) { return entry.code === code; });
      var applicable = Boolean(discount && discount.applicable !== false);
      await restoreItems(reduced.removed);
      var finalCart = await finalUpdate(applicable ? code : '');
      restoreSelectionSnapshot(selectionBeforeEvaluation);
      return { applicable: applicable, cart: finalCart };
    } catch (error) {
      if (reduced) await restoreItems(reduced.removed).catch(function (restoreError) { console.error('[Cart transaction] Restore failed.', restoreError); });
      await finalUpdate('').catch(function () {});
      restoreSelectionSnapshot(selectionBeforeEvaluation);
      throw error;
    }
  }
  function applyDiscount(code) {
    return locked(async function () {
      var result = await evaluate(String(code || '').trim());
      voucherNeedsRevalidation = false;
      renderVoucherState();
      return result;
    });
  }
  function removeDiscount() {
    return locked(async function () {
      var cart = await finalUpdate('');
      voucherNeedsRevalidation = false;
      renderVoucherState();
      return cart;
    });
  }

  function priceLines() {
    var data = document.querySelector('[data-cart-checkout-prices]');
    try { return data ? JSON.parse(data.textContent || '[]') : []; } catch (_) { return []; }
  }
  function selectedTotal() {
    var current = readSelection();
    var lines = priceLines();
    if (current === null || !lines.length) return null;
    var mains = lines.filter(function (item) { return item.type !== 'print_fee' && item.hamperRole !== 'packaging' && current.has(item.key); });
    var allMains = lines.filter(function (item) { return item.type !== 'print_fee' && item.hamperRole !== 'packaging'; });
    var data = document.querySelector('[data-cart-checkout-prices]');
    var cartTotal = Number(data && data.dataset.cartTotal);
    if (allMains.length && mains.length === allMains.length && Number.isFinite(cartTotal)) return cartTotal;
    var designs = new Set(mains.map(function (item) { return item.designId; }).filter(Boolean));
    var hampers = new Set(mains.map(function (item) { return item.hamperId; }).filter(Boolean));
    return lines.reduce(function (total, item) {
      var include = current.has(item.key);
      if (item.type === 'print_fee') include = designs.has(item.designId);
      if (item.hamperRole === 'packaging') include = hampers.has(item.hamperId);
      return include ? total + Number(item.price || 0) : total;
    }, 0);
  }
  function formatMoney(cents, format, currency) {
    return format.replace(/{{\s*(\w+)\s*}}/g, function (_, token) {
      if (token === 'currency') return currency;
      var comma = token.indexOf('comma_separator') !== -1 || token.indexOf('space_separator') !== -1;
      var noDecimals = token.indexOf('no_decimals') !== -1;
      var space = token.indexOf('space_separator') !== -1;
      var amount = (cents / 100).toFixed(noDecimals ? 0 : 2).split('.');
      amount[0] = amount[0].replace(/\B(?=(\d{3})+(?!\d))/g, space ? ' ' : (comma ? '.' : ','));
      return noDecimals ? amount[0] : amount[0] + (comma || space ? ',' : '.') + amount[1];
    });
  }
  function updateTotal() {
    var total = selectedTotal();
    if (total === null) return;
    var data = document.querySelector('[data-cart-checkout-prices]');
    var text = formatMoney(total, data && data.dataset.moneyFormat || '{{amount}}', data && data.dataset.currency || '');
    document.querySelectorAll('[data-cart-subtotal]').forEach(function (node) { node.textContent = text; node.setAttribute('value', text); });
  }
  function hasSelection() { var value = readSelection(); return value === null || value.size > 0; }
  function syncInputs() {
    var value = readSelection() || new Set();
    document.querySelectorAll('[data-cart-checkout-line]').forEach(function (input) { input.checked = value.has(input.value); });
    document.querySelectorAll('[name="checkout"]').forEach(function (button) { button.disabled = busy || !hasSelection(); });
    updateTotal();
  }
  function onChange(event) {
    var input = event.target.closest('[data-cart-checkout-line]');
    if (!input || busy) return;
    if (selected === null) selected = new Set();
    var descriptor = inputDescriptor(input);
    var matches = selectionLines.filter(function (line) { return line.key === descriptor.key || line.identity === descriptor.identity; });
    if (!matches.length) selectionLines.push(Object.assign({}, descriptor, { selected: input.checked }));
    matches.forEach(function (line) { line.selected = input.checked; });
    if (input.checked) selected.add(descriptor.key); else selected.delete(descriptor.key);
    prepared = false;
    writeSelection();
    syncInputs();
    markVoucherForRevalidation();
  }
  function onMutations(records) {
    var relevant = records.some(function (record) {
      return Array.from(record.addedNodes).concat(Array.from(record.removedNodes)).some(function (node) {
        return node && node.nodeType === 1 && (node.matches('[data-cart-checkout-line], [data-cart-checkout-prices], [data-cart-subtotal]') || node.querySelector('[data-cart-checkout-line], [data-cart-checkout-prices], [data-cart-subtotal]'));
      });
    });
    if (!relevant || syncing) return;
    syncing = true;
    Promise.resolve().then(function () { syncing = false; initializeSelection(); renderVoucherState(); });
  }

  async function prepareUnlocked() {
    if (prepared) return getCart();
    if (window.DikadoCartSync && typeof window.DikadoCartSync.pauseForCheckout === 'function') window.DikadoCartSync.pauseForCheckout();
    if (window.CustomCartBundle && typeof window.CustomCartBundle.ensureIntegrity === 'function') await window.CustomCartBundle.ensureIntegrity();
    var cart = await getCart();
    var keep = includedKeys(cart, true);
    if (!Array.from(keep).some(function (key) { return cart.items.some(function (item) { return item.key === key && isMain(item); }); })) throw new Error('Pilih minimal satu produk untuk checkout.');
    var removed = cart.items.filter(function (item) { return !keep.has(item.key); });
    if (removed.length) {
      localStorage.setItem(RESTORE_KEY, JSON.stringify({ cartToken: cart.token, createdAt: Date.now(), items: removed.map(serialize) }));
      var updates = {};
      removed.forEach(function (item) { updates[item.key] = 0; });
      cart = await post('cart/update.js', { updates: updates });
    }
    prepared = true;
    return cart;
  }
  function prepare() {
    return locked(async function () {
      checkoutValidationActive = true;
      setBusy(true);
      try {
        var current = await getCart();
        var code = activeCode(current);
        if (code) {
          var validation = await evaluate(code);
          if (!validation.applicable) {
            voucherNeedsRevalidation = false;
            renderVoucherState();
            var invalid = new Error(VOUCHER_INVALID_MESSAGE);
            invalid.code = 'VOUCHER_INVALID';
            throw invalid;
          }
          voucherNeedsRevalidation = false;
          renderVoucherState();
        }
        return await prepareUnlocked();
      }
      catch (error) { await restoreUnlocked().catch(function () {}); throw error; }
      finally { checkoutValidationActive = false; }
    });
  }
  async function restoreUnlocked() {
    var raw = localStorage.getItem(RESTORE_KEY);
    if (!raw) return;
    var snapshot;
    try { snapshot = JSON.parse(raw); } catch (_) { localStorage.removeItem(RESTORE_KEY); return; }
    if (!snapshot.items || !snapshot.items.length) { localStorage.removeItem(RESTORE_KEY); return; }
    await restoreItems(snapshot.items);
    localStorage.removeItem(RESTORE_KEY);
    prepared = false;
    selected = null;
    readSelection();
  }
  function restore() { return locked(restoreUnlocked); }
  function isSelected(key) { var value = readSelection(); return value === null || value.has(key); }
  function setSelected(keys) {
    selected = new Set(Array.from(keys || []).map(String));
    selectionLines = visibleLines().map(function (line) { return Object.assign({}, line, { selected: selected.has(line.key) }); });
    prepared = false;
    writeSelection();
    syncInputs();
  }
  function rebaseSelectedCart(cart) {
    selectionLines = (cart && cart.items || []).filter(isMain).map(function (item, index) {
      return {
        key: String(item.key),
        line: index + 1,
        variantId: String(item.variant_id || item.id || ''),
        identity: itemIdentity(item),
        selected: true
      };
    });
    selected = new Set(selectionLines.map(function (line) { return line.key; }));
    prepared = false;
    writeSelection();
  }
  async function onSubmit(event) {
    var submitter = event.submitter;
    if (!submitter || submitter.name !== 'checkout') return;
    var hamperModal = document.querySelector('hamper-modal');
    if (hamperModal) {
      event.preventDefault(); event.stopImmediatePropagation();
      if (typeof hamperModal.openCheckoutPrompt === 'function') await hamperModal.openCheckoutPrompt(event.target, submitter);
      else window.alert('Opsi hamper belum siap. Muat ulang halaman lalu coba lagi.');
      return;
    }
    event.preventDefault(); event.stopImmediatePropagation();
    try { await prepare(); goToPrecheckout(); }
    catch (error) { console.error('[Checkout selection] Could not prepare checkout.', error); window.alert(error.message || 'Produk checkout tidak dapat disiapkan.'); }
  }

  window.CartCheckoutSelection = { isSelected: isSelected, setSelected: setSelected, rebaseSelectedCart: rebaseSelectedCart, prepare: prepare, restore: restore, applyDiscount: applyDiscount, removeDiscount: removeDiscount, markVoucherForRevalidation: markVoucherForRevalidation, invalidVoucherMessage: VOUCHER_INVALID_MESSAGE, goToPrecheckout: goToPrecheckout };
  document.addEventListener('change', onChange);
  document.addEventListener('cart:update', markVoucherForRevalidation);
  document.addEventListener('submit', onSubmit, true);
  new MutationObserver(onMutations).observe(document.body, { childList: true, subtree: true });
  initializeSelection();
  if (!checkoutPath()) restore().then(initializeSelection).catch(function (error) { console.error('[Checkout selection] Restore failed.', error); });
})();
