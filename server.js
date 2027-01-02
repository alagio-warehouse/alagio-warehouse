const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// ── Определяем папку для данных ──
// Если примонтирован Railway Volume — используем /data, иначе __dirname
const DATA_DIR = (() => {
  try {
    fs.accessSync('/data', fs.constants.W_OK);
    console.log('📁 Используем /data (Railway Volume)');
    return '/data';
  } catch {
    console.log('📁 Используем локальную папку');
    return __dirname;
  }
})();

// ── Config (заменить на реальные значения) ──
const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN || '';
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || '';
const SHOPIFY_SECRET = process.env.SHOPIFY_SECRET || 'ВАШ_SHOPIFY_WEBHOOK_SECRET';

// ── Middleware ──
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});
app.use(express.static('public'));
app.use(express.static(__dirname));
app.use('/webhook', express.raw({ type: 'application/json' }));
app.use(express.json({ limit: '20mb' }));

// Явный маршрут для главной страницы
// Метка версии — чтобы точно видеть, какой билд запущен на Railway.
app.get('/api/build', (req, res) => res.json({ build: 'v243', ts: '2027-01-02' }));

app.get('/', (req, res) => {
  const publicPath = path.join(__dirname, 'public', 'index.html');
  const rootPath = path.join(__dirname, 'index.html');
  if (fs.existsSync(publicPath)) {
    res.sendFile(publicPath);
  } else if (fs.existsSync(rootPath)) {
    res.sendFile(rootPath);
  } else {
    res.send('<h1>AlagioStore Server</h1><p>index.html not found. Upload it to /public/ folder.</p>');
  }
});

// ── Хранилище заказов (файл, чтобы не терять при рестарте) ──
const ORDERS_FILE = path.join(DATA_DIR, 'orders.json');
function loadOrders() {
  try { return JSON.parse(fs.readFileSync(ORDERS_FILE, 'utf8')); } catch { return []; }
}
function saveOrders(orders) {
  fs.writeFileSync(ORDERS_FILE, JSON.stringify(orders, null, 2));
}

// ── Хранилище прайс-листа ──
const PRICELIST_FILE = path.join(DATA_DIR, 'pricelist.json');
function loadPriceList() {
  try { return JSON.parse(fs.readFileSync(PRICELIST_FILE, 'utf8')); } catch { return {}; }
}
function savePriceList(data) {
  fs.writeFileSync(PRICELIST_FILE, JSON.stringify(data, null, 2));
}

// ── Хранилище инвентаря ──
const INVENTORY_FILE = path.join(DATA_DIR, 'inventory.json');
function loadInventory() {
  try { return JSON.parse(fs.readFileSync(INVENTORY_FILE, 'utf8')); } catch { return []; }
}
function saveInventory(inv) {
  fs.writeFileSync(INVENTORY_FILE, JSON.stringify(inv, null, 2));
}

// ── Хранилище магазина ──
const SHOPSTOCK_FILE = path.join(DATA_DIR, 'shopstock.json');
function saveShopStockData(data) {
  fs.writeFileSync(SHOPSTOCK_FILE, JSON.stringify(data, null, 2));
}

const SHOWROOM_FILE = path.join(DATA_DIR, 'showroom.json');
function loadShowroom() {
  try { return JSON.parse(fs.readFileSync(SHOWROOM_FILE, 'utf8')); } catch { return []; }
}
function saveShowroom(data) {
  fs.writeFileSync(SHOWROOM_FILE, JSON.stringify(data, null, 2));
}

// ── Фото моделей (ключ "NAME||COLOR" → dataURL) ──
const MODEL_PHOTOS_FILE = path.join(DATA_DIR, 'model_photos.json');
function loadModelPhotos() {
  try { return JSON.parse(fs.readFileSync(MODEL_PHOTOS_FILE, 'utf8')); } catch { return {}; }
}
function saveModelPhotos(data) {
  fs.writeFileSync(MODEL_PHOTOS_FILE, JSON.stringify(data));
}
app.get('/api/model-photos', (req, res) => res.json(loadModelPhotos()));
app.post('/api/model-photos', (req, res) => {
  const incoming = req.body && req.body.photos ? req.body.photos : req.body;
  if (!incoming || typeof incoming !== 'object') return res.status(400).json({ error: 'photos обязателен' });
  const cur = loadModelPhotos();
  let added = 0;
  for (const k of Object.keys(incoming)) {
    if (incoming[k]) { cur[k] = incoming[k]; added++; }
  }
  saveModelPhotos(cur);
  res.json({ ok: true, count: Object.keys(cur).length, added });
});

// ── Розничный прайс-лист по моделям: { "NAME||MATERIAL||COLOR": цена } ──
const RETAIL_PRICES_FILE = path.join(DATA_DIR, 'retail_prices.json');
function loadRetailPrices() {
  try { return JSON.parse(fs.readFileSync(RETAIL_PRICES_FILE, 'utf8')); } catch { return {}; }
}
function saveRetailPrices(data) {
  fs.writeFileSync(RETAIL_PRICES_FILE, JSON.stringify(data, null, 2));
}
app.get('/api/retail-prices', (req, res) => res.json(loadRetailPrices()));
app.post('/api/retail-prices', (req, res) => {
  const incoming = req.body && req.body.prices ? req.body.prices : req.body;
  if (!incoming || typeof incoming !== 'object') return res.status(400).json({ error: 'prices обязателен' });
  // Мердж: обновляем/добавляем, не теряя остальные ключи
  const cur = loadRetailPrices();
  let n = 0;
  for (const k of Object.keys(incoming)) {
    const v = Number(incoming[k]);
    if (isFinite(v) && v >= 0) { cur[k] = v; n++; }
  }
  saveRetailPrices(cur);
  res.json({ ok: true, count: Object.keys(cur).length, updated: n });
});

app.get('/api/showroom', (req, res) => res.json(loadShowroom()));
app.post('/api/showroom', (req, res) => {
  const data = req.body;
  if (!Array.isArray(data)) return res.status(400).json({ error: 'Expected array' });
  saveShowroom(data);
  const v = bumpInvVersion();
  console.log(`🏛️ showroom сохранён: ${data.length} позиций (v${v})`);
  res.json({ ok: true, count: data.length, version: v });
});

function loadShopStock() {
  try { return JSON.parse(fs.readFileSync(SHOPSTOCK_FILE, 'utf8')); } catch { return []; }
}

// ── Telegram уведомление (с разделением по темам супергруппы) ──
// Темы форума Alagio Warehouse: chat_id -1004335682227
const TG_TOPICS = {
  transfer: 2,   // 📦 Перемещения
  shop_sale: 4,  // 🛍️ Заказы из магазина
  online: 6      // 🌐 Он-лайн заказы
};

async function sendTelegram(text, topic) {
  const url = `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`;
  const threadId = TG_TOPICS[topic];

  // Telegram лимит 4096 символов — режем длинные сообщения по строкам
  const LIMIT = 3800;
  const parts = [];
  if ((text || '').length <= LIMIT) {
    parts.push(text);
  } else {
    let cur = '';
    for (const line of String(text).split('\n')) {
      if ((cur + '\n' + line).length > LIMIT) {
        if (cur) parts.push(cur);
        cur = line.length > LIMIT ? line.slice(0, LIMIT) : line;
      } else {
        cur = cur ? cur + '\n' + line : line;
      }
    }
    if (cur) parts.push(cur);
    parts.forEach((p, i) => { if (parts.length > 1) parts[i] = p + `\n<i>(часть ${i+1}/${parts.length})</i>`; });
  }

  let lastError = null;
  let messageId = null;   // id первого отправленного сообщения (для возможного удаления/редактирования)
  for (const part of parts) {
    const body = { chat_id: TELEGRAM_CHAT_ID, text: part, parse_mode: 'HTML' };
    if (threadId) body.message_thread_id = threadId;
    try {
      let res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      let data = await res.json();
      if (!data.ok && String(data.description || '').includes("can't parse entities")) {
        // Битый HTML в тексте — повторяем без разметки
        delete body.parse_mode;
        res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        data = await res.json();
      }
      if (data.ok && data.result && messageId === null) messageId = data.result.message_id;
      if (!data.ok) {
        console.error('Telegram error:', data);
        lastError = data.description || 'unknown';
      }
    } catch (e) {
      console.error('Telegram send failed:', e.message);
      lastError = e.message;
    }
  }
  return { ok: !lastError, error: lastError, messageId };
}

// Удалить сообщение в Telegram по его message_id
async function deleteTelegram(messageId) {
  if (!messageId) return;
  try {
    await fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/deleteMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, message_id: messageId })
    });
  } catch (e) {
    console.error('Telegram delete failed:', e.message);
  }
}

// Текст уведомления по онлайн-заказу (единый формат для нового и обновлённого)
function buildOrderTgText(order, opts = {}) {
  const itemsText = (order.lineItems || []).map(li => {
    const srcIcon = li.source === 'warehouse' ? '🏭' : li.source === 'shop' ? '🛍️' : '📦';
    return `  • <b>${li.title}</b>${li.size ? ` EU${li.size}` : ''} × ${li.qty}\n    ${srcIcon} <code>${li.location}</code>${li.barcode ? ` · ${li.barcode}` : ''}`;
  }).join('\n');
  const head = opts.updated
    ? `✏️ <b>${order.shopifyOrderName || order.id} — место забора обновлено</b>`
    : `🛒 <b>Новый заказ ${order.shopifyOrderName || order.id}</b>`;
  return `${head}\n` +
    `👤 ${order.customer || ''}\n` +
    `📍 ${order.address || ''}\n\n` +
    `${itemsText}\n\n` +
    `💰 ${order.total || ''}`;
}

// ── Верификация Shopify webhook ──
function verifyShopify(req) {
  if (!SHOPIFY_SECRET || SHOPIFY_SECRET === 'ВАШ_SHOPIFY_WEBHOOK_SECRET') return true; // dev mode
  const hmac = req.headers['x-shopify-hmac-sha256'];
  const hash = crypto
    .createHmac('sha256', SHOPIFY_SECRET)
    .update(req.body)
    .digest('base64');
  return hmac === hash;
}

// ── Найти товар по штрихкоду → склад → магазин ──
function findByBarcode(barcode) {
  if (!barcode) return null;
  const bc = String(barcode).trim();

  // 1. Ищем на складе по barcode
  const inv = loadInventory();
  const warehouseItem = inv.find(item =>
    item.barcode && String(item.barcode).trim() === bc && item.qty > 0
  );
  if (warehouseItem) {
    return { source: 'warehouse', location: warehouseItem.location, item: warehouseItem };
  }

  // 2. Шоурум — приоритетнее магазина
  const showroom = loadShowroom();
  const srItem = showroom.find(item =>
    item.barcode && String(item.barcode).trim() === bc && (item.qty||0) > 0
  );
  if (srItem) {
    return { source: 'showroom', location: 'Шоурум', item: srItem };
  }

  // 3. Ищем в магазине НАПРЯМУЮ (не завися от справочника barcodes.json)
  const shopStock = loadShopStock();
  const shopItem = shopStock.find(item =>
    item.barcode && String(item.barcode).trim() === bc && item.shopQty > 0
  );
  if (shopItem) {
    return { source: 'shop', location: 'Магазин', item: shopItem };
  }

  // 3. ШК известен системе (склад/магазин/справочник), но нигде нет в наличии
  const barcodes = loadBarcodes();
  const knownInRef = Object.keys(barcodes).some(k => String(barcodes[k]).trim() === bc);
  const knownInInv = inv.some(item => item.barcode && String(item.barcode).trim() === bc);
  const knownInShop = shopStock.some(item => item.barcode && String(item.barcode).trim() === bc);
  const knownInShowroom = showroom.some(item => item.barcode && String(item.barcode).trim() === bc);
  if (knownInRef || knownInInv || knownInShop || knownInShowroom) {
    return { source: 'none', location: '❌ нет в наличии', item: null };
  }

  return null;
}

// ── Найти товар на складе (fallback по названию+размеру) ──
function findInInventory(productName, size) {
  const inv = loadInventory();
  // Название с Shopify может быть длиннее: "Ogni Giorno suede sneaker" vs "Ogni Giorno"
  // Проверяем оба направления: имя из склада входит в название Shopify, или наоборот
  const nameShopify = productName.toLowerCase();
  const sz = String(size);

  const nameMatches = (inventoryName) => {
    const n = inventoryName.toLowerCase();
    return nameShopify.includes(n) || n.includes(nameShopify);
  };

  // Сначала склад
  const warehouseItem = inv.find(item =>
    nameMatches(item.name) &&
    String(item.size) === sz &&
    item.qty > 0
  );
  if (warehouseItem) return { source: 'warehouse', location: warehouseItem.location, item: warehouseItem };

  // Потом магазин
  const shopStock = loadShopStock();
  const shopItem = shopStock.find(item =>
    nameMatches(item.name) &&
    String(item.size) === sz &&
    item.shopQty > 0
  );
  if (shopItem) return { source: 'shop', location: 'Магазин', item: shopItem };

  return null;
}

// ── Пересчитать location для всех заказов у которых '❓ не найдено' ──
app.post('/api/orders/rematch', (req, res) => {
  const orders = loadOrders();
  let fixed = 0;
  orders.forEach(o => {
    if (!o.lineItems) return;
    o.lineItems.forEach(li => {
      if (li.location && !li.location.includes('не найдено')) return;
      const barcode = li.barcode || null;
      // Только по штрихкоду
      let found = barcode ? findByBarcode(barcode) : null;
      if (found) {
        const sourceLabel = found.source === 'shop' ? ' (Магазин)' : found.source === 'warehouse' ? ' (Склад)' : found.source === 'showroom' ? ' (Шоурум)' : '';
        li.location = found.location + sourceLabel;
        li.source = found.source;
        fixed++;
      }
    });
  });
  saveOrders(orders);
  res.json({ ok: true, fixed });
});

// ════════════════════════════════════════
// WEBHOOK: Shopify → новый заказ
// ════════════════════════════════════════
app.post('/webhook/shopify/orders', async (req, res) => {
  if (!verifyShopify(req)) {
    return res.status(401).send('Unauthorized');
  }

  let order;
  try {
    order = JSON.parse(req.body.toString());
  } catch {
    return res.status(400).send('Bad JSON');
  }

  const orders = loadOrders();
  const shopifyId = String(order.id);

  // Не дублируем
  if (orders.find(o => o.shopifyId === shopifyId)) {
    return res.status(200).send('Duplicate');
  }

  // Получаем штрихкоды через Shopify API по variant_id (вебхук не передаёт barcode)
  const tokenData = loadShopifyToken(); // { shop, token }
  if (!tokenData) console.log('⚠️ Shopify токен не найден — запрос ШК по variant_id невозможен');

  const getBarcodeForVariant = async (variantId) => {
    if (!variantId || !tokenData || !tokenData.token || !tokenData.shop) return null;
    try {
      const r = await fetch(`https://${tokenData.shop}/admin/api/2024-04/variants/${variantId}.json`, {
        headers: { 'X-Shopify-Access-Token': tokenData.token }
      });
      if (!r.ok) { console.log(`⚠️ Variant API ${r.status} для ${variantId}`); return null; }
      const d = await r.json();
      return d.variant?.barcode || null;
    } catch(e) { console.log(`⚠️ Variant API ошибка: ${e.message}`); return null; }
  };

  // Формируем позиции заказа
  const lineItemsRaw = order.line_items || [];
  const lineItems = [];
  for (const item of lineItemsRaw) {
    const size = extractSize(item);
    // Сначала пробуем штрихкод из вебхука, потом запрашиваем через API
    let barcode = item.barcode || null;
    if (!barcode && item.variant_id) {
      barcode = await getBarcodeForVariant(item.variant_id);
      if (barcode) console.log(`  🔍 Штрихкод получен через API для variant ${item.variant_id}: ${barcode}`);
    }

    console.log(`📦 Позиция заказа: "${item.title}" | size: ${size} | barcode: ${barcode} | variant_id: ${item.variant_id}`);

    // Ищем ТОЛЬКО по штрихкоду
    let found = barcode ? findByBarcode(barcode) : null;
    if (found) console.log(`  ✅ Найдено по штрихкоду ${barcode}: ${found.location}`);
    else console.log(`  ❌ Не найдено: barcode=${barcode}`);

    const source = found ? found.source : null;
    const location = found ? found.location : '❓ не найдено';
    const sourceLabel = source === 'shop' ? ' (Магазин)' : source === 'warehouse' ? ' (Склад)' : source === 'showroom' ? ' (Шоурум)' : '';

    lineItems.push({
      title: item.title,
      variant: item.variant_title || '',
      sku: item.sku || '',
      barcode: barcode || '',
      qty: item.quantity,
      size,
      source: source || 'none',
      location: location + sourceLabel
    });
  }

  const newOrder = {
    id: `ORD-${Date.now()}`,
    shopifyId,
    shopifyOrderName: order.name || `#${shopifyId}`,
    customer: `${order.shipping_address?.first_name || ''} ${order.shipping_address?.last_name || ''}`.trim() || order.email || 'Покупатель',
    email: order.email || '',
    phone: order.phone || order.shipping_address?.phone || order.billing_address?.phone || '',
    address: formatAddress(order.shipping_address),
    // Структурированный адрес для FedEx
    shippingAddress: order.shipping_address ? {
      firstName: order.shipping_address.first_name || '',
      lastName: order.shipping_address.last_name || '',
      phone: order.shipping_address.phone || order.phone || order.billing_address?.phone || '',
      address1: order.shipping_address.address1 || '',
      address2: order.shipping_address.address2 || '',
      city: order.shipping_address.city || '',
      zip: order.shipping_address.zip || '',
      provinceCode: order.shipping_address.province_code || '',
      countryCode: order.shipping_address.country_code || 'IT'
    } : null,
    lineItems,
    total: order.total_price ? `${order.total_price} ${order.currency}` : '',
    status: 'new',
    createdAt: new Date().toISOString(),
    time: new Date().toLocaleString('ru-RU')
  };

  orders.unshift(newOrder);
  saveOrders(orders);

  // Telegram уведомление
  const itemsText = lineItems.map(li => {
    const srcIcon = li.source === 'warehouse' ? '🏭' : li.source === 'shop' ? '🛍️' : '❓';
    return `  • <b>${li.title}</b>${li.size ? ` EU${li.size}` : ''} × ${li.qty}\n    ${srcIcon} <code>${li.location}</code>${li.barcode ? ` · ${li.barcode}` : ''}`;
  }).join('\n');

  const tgRes = await sendTelegram(
    `🛒 <b>Новый заказ ${newOrder.shopifyOrderName}</b>\n` +
    `👤 ${newOrder.customer}\n` +
    `📍 ${newOrder.address}\n\n` +
    `${itemsText}\n\n` +
    `💰 ${newOrder.total}\n` +
    `🔗 Открыть склад: ${process.env.APP_URL || 'http://localhost:3000'}`
  , 'online');
  // Запоминаем id сообщения, чтобы при исправлении места забора заменить его
  if (tgRes && tgRes.messageId) { newOrder.tgMsgId = tgRes.messageId; saveOrders(orders); }

  // Пишем в историю
  addHistoryEvent({
    type: 'order_created',
    orderId: newOrder.id,
    shopifyOrderName: newOrder.shopifyOrderName,
    customer: newOrder.customer,
    phone: newOrder.phone,
    email: newOrder.email,
    address: newOrder.address,
    total: newOrder.total,
    items: newOrder.lineItems.map(li => ({
      title: li.title, size: li.size, qty: li.qty,
      barcode: li.barcode || '', location: li.location, source: li.source
    }))
  });

  console.log(`✅ Новый заказ: ${newOrder.shopifyOrderName}`);
  res.status(200).send('OK');
});

// ── Вспомогательные функции ──
function extractSize(item) {
  // Ищем размер в вариантах (EU 38, size: 39, etc.)
  const text = [item.variant_title, item.title, item.sku].join(' ');
  const match = text.match(/\b(3[5-9]|4[0-2])\b/);
  return match ? match[1] : '';
}

function formatAddress(addr) {
  if (!addr) return '—';
  return [addr.address1, addr.city, addr.country].filter(Boolean).join(', ');
}

// ════════════════════════════════════════
// API: Получить заказы
// ════════════════════════════════════════
app.get('/api/orders', (req, res) => {
  res.json(loadOrders());
});

// ── Исправить позицию в заказе ──
app.post('/api/orders/:id/fix-line', async (req, res) => {
  const orders = loadOrders();
  const order = orders.find(o => o.id === req.params.id);
  if (!order) return res.status(404).json({ error: 'Not found' });
  const { lineIdx, barcode, location } = req.body;
  if (!order.lineItems || !order.lineItems[lineIdx]) return res.status(400).json({ error: 'Invalid lineIdx' });
  if (barcode) order.lineItems[lineIdx].barcode = String(barcode);
  if (location) {
    order.lineItems[lineIdx].location = location;
    // Пометка ручной правки: такое место пересчёт на клиенте больше не трогает
    // (оператор выбрал его осознанно — «так выгоднее»).
    order.lineItems[lineIdx].locationManual = true;
  }

  // Обновлённое уведомление в Telegram: шлём новое, старое удаляем.
  // Только для онлайн-заказов, по которым уже было уведомление (есть tgMsgId).
  let tgUpdated = false;
  if (order.tgMsgId) {
    const oldId = order.tgMsgId;
    try {
      const r = await sendTelegram(buildOrderTgText(order, { updated: true }), 'online');
      if (r && r.messageId) { order.tgMsgId = r.messageId; tgUpdated = true; }
      if (tgUpdated) await deleteTelegram(oldId);  // удаляем старое только если новое ушло
    } catch (e) {
      console.error('fix-line TG update failed:', e.message);
    }
  }

  saveOrders(orders);
  res.json({ ok: true, tgUpdated });
});

// ── Ручная стоимость доставки (расход): FedEx без авто-тарифа / правки ──
app.post('/api/orders/:id/ship-cost', (req, res) => {
  const orders = loadOrders();
  const order = orders.find(o => o.id === req.params.id);
  if (!order) return res.status(404).json({ error: 'Not found' });
  let cost = Number(String((req.body || {}).cost).replace(',', '.'));
  if (!isFinite(cost) || cost < 0) return res.status(400).json({ error: 'bad cost' });
  if (order.fedex) order.fedex.cost = `${cost.toFixed(2)} EUR`;      // формат как у авто-тарифа
  else if (order.ship) order.ship.cost = cost;
  else return res.status(400).json({ error: 'на заказе нет отправления' });
  order.shipCostManual = true;
  saveOrders(orders);
  console.log(`💶 Стоимость доставки вручную: ${order.shopifyOrderName || order.id} = €${cost.toFixed(2)}`);
  res.json({ ok: true, cost });
});

// ── Ручная отметка «доставлено» / снять (для заказов без авто-трекинга, напр. ручные) ──
function _ordSetDelivered(order, on) {
  const at = new Date().toISOString();
  if (on) {
    if (order.fedex) { if (!order.fedex.delivered) order.fedex.delivered = { at, status: 'Delivered', manual: true }; }
    else if (order.ship) { if (!order.ship.delivered) order.ship.delivered = { at, status: 'Delivered', manual: true, exact: true }; }
    else order.deliveredAssumed = { at, manual: true };
  } else {
    // снимаем только ручную/предположительную отметку, настоящий трекинг не трогаем
    if (order.fedex && order.fedex.delivered && (order.fedex.delivered.manual || order.fedex.delivered.assumed)) delete order.fedex.delivered;
    if (order.ship && order.ship.delivered && (order.ship.delivered.manual || order.ship.delivered.assumed)) delete order.ship.delivered;
    if (order.deliveredAssumed) delete order.deliveredAssumed;
  }
}
app.post('/api/orders/:id/set-delivered', (req, res) => {
  const orders = loadOrders();
  const order = orders.find(o => o.id === req.params.id);
  if (!order) return res.status(404).json({ error: 'Not found' });
  const on = (req.body || {}).delivered !== false;   // по умолчанию true
  _ordSetDelivered(order, on);
  saveOrders(orders);
  console.log(`📦 Отметка доставки вручную: ${order.shopifyOrderName || order.id} → ${on ? 'доставлен' : 'снято'}`);
  res.json({ ok: true, delivered: on });
});

// ── РАЗОВО: пометить доставленными онлайн-заказы (включая ручные M-) до 01.11.2026, не возвращённые ──
app.get('/api/maint/mark-old-delivered', (req, res) => {
  if (req.query.key !== 'olddeliv-alagio') return res.status(403).json({ error: 'bad key' });
  const CUT = new Date('2026-11-01T00:00:00+01:00').getTime();
  const orders = loadOrders();
  let marked = 0, already = 0;
  for (const o of orders) {
    const isSale = o.source === 'shop_sale' || o.source === 'showroom_sale' || /^S-/.test(String(o.id || ''));
    if (isSale || o.returnedAt) continue;                 // только онлайн-канал, без возвратов
    const created = new Date(o.createdAt || o.date || 0).getTime();
    if (!(created < CUT)) continue;
    const delivered = o.deliveredAssumed || (o.fedex && o.fedex.delivered) || (o.ship && o.ship.delivered);
    if (delivered) { already++; continue; }
    const at = o.createdAt || new Date(CUT).toISOString();
    if (o.fedex) o.fedex.delivered = { at, status: 'Delivered', assumed: true };
    else if (o.ship) o.ship.delivered = { at, status: 'Delivered', assumed: true, exact: true };
    else o.deliveredAssumed = { at, assumed: true };
    marked++;
  }
  saveOrders(orders);
  console.log(`✅ Разовая пометка «доставлено» до 01.11 (онлайн+ручные): отмечено=${marked}, уже было=${already}`);
  res.json({ ok: true, marked, alreadyDelivered: already });
});

// ── Переотправить уведомление в Telegram ──
app.post('/api/orders/:id/notify', async (req, res) => {
  const orders = loadOrders();
  const order = orders.find(o => o.id === req.params.id);
  if (!order) return res.status(404).json({ error: 'Not found' });

  const itemsText = (order.lineItems || []).map(li => {
    const srcIcon = li.source === 'warehouse' ? '🏭' : li.source === 'shop' ? '🛍️' : '📦';
    return `  • <b>${li.title}</b>${li.size ? ` EU${li.size}` : ''} × ${li.qty}\n    ${srcIcon} <code>${li.location}</code>${li.barcode ? ` · ${li.barcode}` : ''}`;
  }).join('\n');

  await sendTelegram(
    `🛒 <b>${order.shopifyOrderName} (повтор)</b>\n` +
    `👤 ${order.customer}\n` +
    `📍 ${order.address}\n\n` +
    `${itemsText}\n\n` +
    `💰 ${order.total}`
  , 'online');
  res.json({ ok: true });
});

// ════════════════════════════════════════
// API: Отгрузить заказ (списать остатки)
// ════════════════════════════════════════
// Списание по позициям заказа + закрытие. Используется ручным fulfill и авто-fulfill по забору FedEx.
// Списание остатка заказа по позициям (склад / магазин / шоурум). Возвращает список результатов.
// Вызывается и при оформлении FedEx-доставки (резерв), и при обычном фулфилле.
function deductOrderStock(order, inv, shop, showroom) {
  const results = [];
  for (const li of order.lineItems) {
    const locU = (li.location || '').toUpperCase();
    const prefShop = locU.includes('МАГАЗИН') && !locU.includes('СКЛАД');
    const prefShowroom = locU.includes('ШОУРУМ');
    const bc = li.barcode ? String(li.barcode) : '';

    const locFromOrder = (li.location || '').replace(/\s*\((Склад|Магазин|Шоурум)\)\s*$/i, '').trim();

    // ── Списание СТРОГО по штрихкоду ──
    // Штрихкод однозначно идентифицирует пару (модель+цвет+размер), поэтому он в приоритете.
    // Иначе легко списать не тот цвет (напр. BRERA Black vs BRERA Suede Cognac одного размера).
    const tryWarehouseByBc = () => {
      if (!bc) return null;
      // сначала ячейка, записанная в заказе, затем любая ячейка с этим ШК
      let item = (locFromOrder && inv.find(i => String(i.barcode) === bc && i.location === locFromOrder && i.qty >= li.qty))
              || inv.find(i => String(i.barcode) === bc && i.qty >= li.qty);
      if (item) { item.qty -= li.qty; return `✅ ${li.title} EU${li.size} с ${item.location} — списано ${li.qty} пар`; }
      return null;
    };
    const tryShowroomByBc = () => {
      const srItem = showroom.find(i => bc && String(i.barcode) === bc && (i.qty || 0) >= li.qty);
      if (srItem) { srItem.qty -= li.qty; return `✅ ${li.title} EU${li.size} из шоурума — списано ${li.qty} пар`; }
      return null;
    };
    const tryShopByBc = () => {
      const shopItem = shop.find(i => bc && String(i.barcode) === bc && (i.shopQty || 0) >= li.qty);
      if (shopItem) { shopItem.shopQty -= li.qty; return `✅ ${li.title} EU${li.size} из магазина — списано ${li.qty} пар`; }
      return null;
    };
    // Резерв ТОЛЬКО когда штрихкода нет вообще — по имени+размеру, со склада.
    // Для онлайн-заказов ШК всегда есть, так что сюда обычно не доходит.
    const tryWarehouseByName = () => {
      let item = (locFromOrder && inv.find(i => i.location === locFromOrder && String(i.size) === String(li.size) && i.qty >= li.qty &&
                i.name.toLowerCase().includes(li.title.split(' ')[0].toLowerCase())))
              || inv.find(i => i.name.toLowerCase().includes(li.title.split(' ')[0].toLowerCase()) &&
                String(i.size) === String(li.size) && i.qty >= li.qty);
      if (item) { item.qty -= li.qty; return `✅ ${li.title} EU${li.size} с ${item.location} — списано ${li.qty} пар`; }
      return null;
    };

    // Порядок мест — по тому, что записано в заказе, но всегда строго по ШК.
    let attempts;
    if (prefShowroom) attempts = [tryShowroomByBc, tryWarehouseByBc, tryShopByBc];
    else if (prefShop) attempts = [tryShopByBc, tryWarehouseByBc, tryShowroomByBc];
    else attempts = [tryWarehouseByBc, tryShowroomByBc, tryShopByBc];
    if (!bc) attempts = [tryWarehouseByName]; // штрихкода нет — только резерв по имени

    let msg = null;
    for (const fn of attempts) { msg = fn(); if (msg) break; }
    results.push(msg || `⚠️ ${li.title} EU${li.size} — не найдено в наличии по штрихкоду (склад/шоурум/магазин)`);
  }
  return results;
}

async function fulfillOrderCore(order, orders, opts = {}) {
  const inv = loadInventory();
  const shop = loadShopStock();
  const showroom = loadShowroom();
  let results;
  if (order.stockDeducted) {
    // Остаток уже списан (например, при оформлении FedEx-доставки) — не списываем повторно
    results = ['ℹ️ Остаток уже списан ранее (при оформлении доставки) — повторного списания нет'];
  } else {
    results = deductOrderStock(order, inv, shop, showroom);
    order.stockDeducted = true;
    order.stockDeductedAt = new Date().toISOString();
  }

  order.status = 'done';
  order.fulfilledAt = new Date().toISOString();
  saveOrders(orders);
  saveInventory(inv);
  saveShopStockData(shop);
  saveShowroom(showroom);

  // Пишем в историю
  addHistoryEvent({
    type: 'order_fulfilled',
    orderId: order.id,
    shopifyOrderName: order.shopifyOrderName,
    customer: order.customer,
    fulfilledAt: order.fulfilledAt,
    results,
    items: order.lineItems.map(li => ({
      title: li.title, size: li.size, qty: li.qty, location: li.location
    }))
  });

  // Уведомление в Telegram
  await sendTelegram(
    (opts.reason ? opts.reason + '\n' : '') +
    `✅ <b>Заказ ${order.shopifyOrderName} отгружен</b>\n\n` +
    results.join('\n')
  , 'online');

  return results;
}

app.post('/api/orders/:id/fulfill', async (req, res) => {
  const orders = loadOrders();
  const order = orders.find(o => o.id === req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (order.status === 'done' && order.fulfilledAt) return res.status(400).json({ error: 'Already fulfilled' });
  try {
    const results = await fulfillOrderCore(order, orders);
    res.json({ ok: true, results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ════════════════════════════════════════
// API: Инвентарь (чтение и запись)
// ════════════════════════════════════════
// ── Версия инвентаря (защита от затирания при работе с нескольких устройств) ──
const INV_VERSION_FILE = path.join(DATA_DIR, 'inventory_version.json');
function loadInvVersion() {
  try { return JSON.parse(fs.readFileSync(INV_VERSION_FILE, 'utf8')).v || 0; } catch { return 0; }
}
function saveInvVersion(v) {
  fs.writeFileSync(INV_VERSION_FILE, JSON.stringify({ v, ts: new Date().toISOString() }));
}
function bumpInvVersion() {
  const v = loadInvVersion() + 1;
  saveInvVersion(v);
  return v;
}

app.get('/api/inventory', (req, res) => {
  res.json(loadInventory());
});

// Инвентарь + версия одним запросом
app.get('/api/inventory/versioned', (req, res) => {
  res.json({ version: loadInvVersion(), inventory: loadInventory() });
});

// Патч штрихкодов в shopstock по name+material+color+size
app.post('/api/shopstock/patch-barcodes', (req, res) => {
  const { updates } = req.body;
  if (!updates || !Array.isArray(updates)) return res.status(400).json({ error: 'updates required' });
  const shop = loadShopStock();
  const results = [];
  updates.forEach(u => {
    const item = shop.find(i =>
      i.name === u.name &&
      (i.material||'') === (u.material||'') &&
      i.color === u.color &&
      String(i.size||'') === String(u.size||'')
    );
    if (item) {
      const old = item.barcode;
      item.barcode = u.barcode;
      results.push(`✅ ${u.name} ${u.color} EU${u.size}: ${old} → ${u.barcode}`);
    } else {
      results.push(`⚠️ Не найдено: ${u.name} ${u.color} EU${u.size}`);
    }
  });
  saveShopStockData(shop);
  res.json({ ok: true, results });
});

// Патч штрихкодов в inventory по name+material+color+size
app.post('/api/inventory/patch-barcodes', (req, res) => {
  const { updates } = req.body;
  if (!updates || !Array.isArray(updates)) return res.status(400).json({ error: 'updates required' });
  const inv = loadInventory();
  const results = [];
  updates.forEach(u => {
    const items = inv.filter(i =>
      i.name === u.name &&
      (i.material||'') === (u.material||'') &&
      i.color === u.color &&
      String(i.size||'') === String(u.size||'')
    );
    if (items.length > 0) {
      items.forEach(i => { i.barcode = u.barcode; });
      results.push(`✅ ${u.name} ${u.color} EU${u.size} (${items.length} ячеек): → ${u.barcode}`);
    } else {
      results.push(`⚠️ Не найдено: ${u.name} ${u.color} EU${u.size}`);
    }
  });
  saveInventory(inv);
  res.json({ ok: true, results });
});

// Патч конкретной позиции по id
app.post('/api/inventory/patch', (req, res) => {
  const { id, qty } = req.body;
  if (!id || qty === undefined) return res.status(400).json({ error: 'id and qty required' });
  const inv = loadInventory();
  const item = inv.find(i => i.id === id);
  if (!item) return res.status(404).json({ error: 'Not found' });
  const oldQty = item.qty;
  item.qty = qty;
  saveInventory(inv);
  res.json({ ok: true, id, oldQty, newQty: qty, name: item.name, color: item.color, size: item.size });
});

app.post('/api/inventory', (req, res) => {
  // Поддерживаем два формата:
  //  старый: [items]  — без проверки версии (для совместимости)
  //  новый:  { baseVersion, inventory } — с optimistic locking
  const body = req.body;

  if (Array.isArray(body)) {
    // Старый клиент — сохраняем как раньше, но версию всё равно двигаем
    saveInventory(body);
    const v = bumpInvVersion();
    return res.json({ ok: true, count: body.length, version: v });
  }

  const { baseVersion, inventory: inv } = body || {};
  if (!Array.isArray(inv)) return res.status(400).json({ error: 'Expected array' });

  const serverVersion = loadInvVersion();
  if (typeof baseVersion === 'number' && baseVersion !== serverVersion) {
    // Клиент отталкивался от устаревших данных — отклоняем, отдаём свежие
    console.log(`🛡️ Инвентарь: конфликт версий (клиент ${baseVersion}, сервер ${serverVersion}) — сохранение отклонено`);
    return res.status(409).json({
      ok: false,
      error: 'version_conflict',
      version: serverVersion,
      inventory: loadInventory()
    });
  }

  saveInventory(inv);
  const v = bumpInvVersion();
  res.json({ ok: true, count: inv.length, version: v });
});

// ════════════════════════════════════════
// API: Удалить заказ
// ════════════════════════════════════════
app.delete('/api/orders/:id', (req, res) => {
  const orders = loadOrders();
  const filtered = orders.filter(o => o.id !== req.params.id);
  if (filtered.length === orders.length) return res.status(404).json({ error: 'Not found' });
  saveOrders(filtered);
  console.log(`🗑 Заказ удалён: ${req.params.id}`);
  res.json({ ok: true });
});

// ════════════════════════════════════════
// ИСТОРИЯ СОБЫТИЙ (аналитика)
// ════════════════════════════════════════
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');

function loadHistory() {
  try { return JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')); } catch { return []; }
}
function saveHistory(data) {
  fs.writeFileSync(HISTORY_FILE, JSON.stringify(data, null, 2));
}
function addHistoryEvent(event) {
  const history = loadHistory();
  history.push({
    ...event,
    ts: new Date().toISOString()
  });
  saveHistory(history);
}

// Получить историю (с фильтрами)
app.get('/api/history', (req, res) => {
  let history = loadHistory();
  const { type, from, to, limit } = req.query;
  if (type) history = history.filter(e => e.type === type);
  if (from) history = history.filter(e => e.ts >= from);
  if (to)   history = history.filter(e => e.ts <= to);
  history = history.sort((a, b) => b.ts.localeCompare(a.ts));
  if (limit) history = history.slice(0, parseInt(limit));
  res.json(history);
});

// Записать событие в историю
app.post('/api/history', (req, res) => {
  const event = req.body;
  if (!event || !event.type) return res.status(400).json({ error: 'Missing type' });
  addHistoryEvent(event);
  res.json({ ok: true });
});

// ════════════════════════════════════════
// API: Магазин (shopstock)
// ════════════════════════════════════════
const SHOPSTOCK_FILE2 = path.join(DATA_DIR, 'shopstock.json');

app.get('/api/shopstock', (req, res) => {
  try { res.json(JSON.parse(fs.readFileSync(SHOPSTOCK_FILE2, 'utf8'))); }
  catch { res.json([]); }
});

app.post('/api/shopstock', (req, res) => {
  const data = req.body;
  if (!Array.isArray(data)) return res.status(400).json({ error: 'Expected array' });
  fs.writeFileSync(SHOPSTOCK_FILE2, JSON.stringify(data, null, 2));
  res.json({ ok: true, count: data.length });
});

// ════════════════════════════════════════
// API: Синхронизация заказов (полная запись)
// ════════════════════════════════════════
app.post('/api/orders/sync', (req, res) => {
  const data = req.body;
  if (!Array.isArray(data)) return res.status(400).json({ error: 'Expected array' });

  // МЕРДЖ вместо перезаписи: защищаем от затирания заказы, которых ещё нет
  // в присланном списке. Раньше защищались ТОЛЬКО свежие вебхук-заказы Shopify,
  // а ручные продажи (из магазина/шоурума, без shopifyId) мог затереть второй
  // телефон, отправивший свой список без них → продажи пропадали, хотя остатки
  // уже списаны. Теперь защищаем ЛЮБОЙ недавний заказ (окно 48 ч) независимо от
  // источника. Реальные удаления идут через DELETE /api/orders/:id, поэтому
  // «удаление пропуском» для свежих заказов не нужно.
  const current = loadOrders();
  const sentIds = new Set(data.map(o => String(o.id)));
  const windowMs = 48 * 60 * 60 * 1000;
  const cutoff = Date.now() - windowMs;

  const preserved = current.filter(o => {
    if (sentIds.has(String(o.id))) return false; // есть в присланном — берём версию браузера
    // Дата: берём самую позднюю из известных меток времени заказа
    const ts = Math.max(
      o.createdAt ? new Date(o.createdAt).getTime() : 0,
      o.fulfilledAt ? new Date(o.fulfilledAt).getTime() : 0,
      o.time ? new Date(o.time).getTime() : 0
    );
    // Нет вообще метки времени — на всякий случай сохраняем (не теряем данные)
    if (!ts) return true;
    return ts > cutoff; // недавний заказ, которого отправитель ещё не видел — сохраняем
  });

  if (preserved.length > 0) {
    console.log(`🛡️ Защищено от затирания ${preserved.length} недавних заказов`);
  }

  const merged = [...preserved, ...data];
  saveOrders(merged);
  res.json({ ok: true, count: merged.length, preserved: preserved.length });
});

// ════════════════════════════════════════
// SHOPIFY OAUTH
// ════════════════════════════════════════
const SHOPIFY_CLIENT_ID = process.env.SHOPIFY_CLIENT_ID || '';
const SHOPIFY_CLIENT_SECRET = process.env.SHOPIFY_CLIENT_SECRET || '';
const SHOPIFY_SCOPES = 'read_products,write_products,read_inventory,write_inventory,read_locations,read_orders';
const APP_URL = process.env.APP_URL || 'https://alagio-warehouse-production.up.railway.app';

// Шаг 1: Редирект на Shopify для авторизации
app.get('/auth/shopify', (req, res) => {
  const shop = req.query.shop || 'alagio-2.myshopify.com';
  const redirectUri = `${APP_URL}/auth/shopify/callback`;
  const installUrl = `https://${shop}/admin/oauth/authorize?client_id=${SHOPIFY_CLIENT_ID}&scope=${SHOPIFY_SCOPES}&redirect_uri=${redirectUri}`;
  res.redirect(installUrl);
});

// Шаг 2: Callback — получаем токен
app.get('/auth/shopify/callback', async (req, res) => {
  const { shop, code } = req.query;
  if (!shop || !code) return res.status(400).send('Missing shop or code');

  try {
    const tokenRes = await fetch(`https://${shop}/admin/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: SHOPIFY_CLIENT_ID,
        client_secret: SHOPIFY_CLIENT_SECRET,
        code
      })
    });
    const data = await tokenRes.json();
    const token = data.access_token;

    if (!token) return res.status(400).send('Failed to get token: ' + JSON.stringify(data));

    // Сохраняем токен
    const tokenFile = path.join(DATA_DIR, 'shopify_token.json');
    fs.writeFileSync(tokenFile, JSON.stringify({ shop, token }, null, 2));
    console.log(`✅ Shopify токен получен для ${shop}`);

    res.send(`<h2>✅ Успешно!</h2><p>Токен для ${shop} сохранён.</p><p>Теперь можно закрыть эту страницу.</p>`);
  } catch(e) {
    res.status(500).send('Error: ' + e.message);
  }
});

// Получить сохранённый токен
function loadShopifyToken() {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'shopify_token.json'), 'utf8'));
    return data;
  } catch { return null; }
}

// Проверить токен
app.get('/auth/shopify/token', (req, res) => {
  const data = loadShopifyToken();
  if (!data) return res.json({ ok: false, message: 'Токен не найден' });
  res.json({ ok: true, shop: data.shop, token: data.token.substring(0, 8) + '...' });
});

// ════════════════════════════════════════
// SHOPIFY INVENTORY SYNC
// ════════════════════════════════════════

// Посмотреть локации магазина
app.get('/api/shopify/locations', async (req, res) => {
  const tokenData = loadShopifyToken();
  if (!tokenData) return res.status(400).json({ error: 'Не авторизован' });
  const { shop, token } = tokenData;
  const r = await fetch(`https://${shop}/admin/api/2024-04/locations.json`, {
    headers: { 'X-Shopify-Access-Token': token }
  });
  res.json(await r.json());
});

// Тест синхронизации одного штрихкода
// ── Надёжный поиск варианта Shopify по штрихкоду (GraphQL, по индексу, без перебора) ──
async function findVariantByBarcode(shop, token, barcode) {
  const bc = String(barcode).trim();
  const query = `query($q:String!){ productVariants(first:5, query:$q){ edges{ node{ id title barcode product{ id } inventoryItem{ id } } } } }`;
  const r = await fetch(`https://${shop}/admin/api/2024-04/graphql.json`, {
    method: 'POST',
    headers: { 'X-Shopify-Access-Token': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables: { q: `barcode:${bc}` } })
  });
  if (r.status === 429) { await new Promise(x => setTimeout(x, 2500)); return findVariantByBarcode(shop, token, bc); }
  const d = await r.json();
  const edges = d?.data?.productVariants?.edges || [];
  const node = (edges.find(e => String(e.node.barcode).trim() === bc) || edges[0] || {}).node;
  if (!node || !node.inventoryItem || !node.inventoryItem.id) return null;
  return {
    inventory_item_id: String(node.inventoryItem.id).split('/').pop(),
    variant_id: String(node.id).split('/').pop(),
    product_id: node.product ? String(node.product.id).split('/').pop() : null,
    title: node.title,
    barcode: node.barcode
  };
}

// ── Выгрузка розничных цен с Shopify: { штрихкод: цена } ──
app.get('/api/shopify/prices', async (req, res) => {
  const tokenData = loadShopifyToken();
  if (!tokenData || !tokenData.token) return res.status(400).json({ error: 'Shopify не авторизован' });
  const { shop, token } = tokenData;
  const prices = {};
  let cursor = null, pages = 0, variants = 0;
  try {
    while (pages < 80) { // до 20000 вариантов
      const query = `query($cursor:String){ productVariants(first:250, after:$cursor){ pageInfo{ hasNextPage endCursor } edges{ node{ barcode price } } } }`;
      const r = await fetch(`https://${shop}/admin/api/2024-04/graphql.json`, {
        method: 'POST',
        headers: { 'X-Shopify-Access-Token': token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, variables: { cursor } })
      });
      if (r.status === 429) { await new Promise(x => setTimeout(x, 2500)); continue; }
      const d = await r.json();
      const conn = d && d.data && d.data.productVariants;
      if (!conn) return res.status(502).json({ error: 'Shopify GraphQL: ' + JSON.stringify(d.errors || d).slice(0, 300) });
      conn.edges.forEach(e => {
        const n = e.node; const bc = String(n.barcode || '').trim(); const p = parseFloat(n.price);
        if (bc && isFinite(p) && p > 0) { prices[bc] = p; variants++; }
      });
      pages++;
      if (!conn.pageInfo.hasNextPage) break;
      cursor = conn.pageInfo.endCursor;
    }
    res.json({ ok: true, prices, variants });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Создать новый товар на Shopify (один цвет = один товар, как у цветов) ──
// body: { title, price, barcode, qty, name, color, productType }
// Картинку берём из B2B-каталога по name+color (если есть).
app.post('/api/shopify/create-product', async (req, res) => {
  const tokenData = loadShopifyToken();
  if (!tokenData || !tokenData.token) return res.status(400).json({ error: 'Shopify не авторизован' });
  const { shop, token } = tokenData;
  const headers = { 'X-Shopify-Access-Token': token, 'Content-Type': 'application/json' };
  const { title, price, barcode, qty, name, color, productType } = req.body || {};
  if (!title || price == null || !barcode) return res.status(400).json({ error: 'Нужны title, price, barcode' });

  try {
    // Проверка: такой ШК ещё не заведён
    const existing = await findVariantByBarcode(shop, token, String(barcode).trim());
    if (existing) return res.status(409).json({ error: `Штрихкод ${barcode} уже есть на Shopify (вариант ${existing.variant_id})` });

    // Картинка из B2B-каталога по name+color
    let images = [];
    if (name && color) {
      const cat = loadB2bCatalog();
      const hit = (Array.isArray(cat) ? cat : []).find(i =>
        String(i.name || '').toLowerCase() === String(name).toLowerCase() &&
        String(i.color || '').toLowerCase() === String(color).toLowerCase());
      if (hit && typeof hit.photo === 'string' && hit.photo.startsWith('data:image')) {
        const b64 = hit.photo.split(',')[1];
        if (b64) images = [{ attachment: b64 }];
      }
    }

    const body = { product: {
      title,
      vendor: 'ALAGIO',
      product_type: productType || 'Brooches & Lapel Pins',
      status: 'active',
      published_scope: 'web',
      tags: color ? [color] : [],
      variants: [{
        price: Number(price).toFixed(2),
        barcode: String(barcode).trim(),
        sku: String(barcode).trim(),
        inventory_management: 'shopify',
        inventory_policy: 'deny',
        requires_shipping: true,
        taxable: true
      }],
      images
    }};

    const cr = await fetch(`https://${shop}/admin/api/2024-04/products.json`, { method: 'POST', headers, body: JSON.stringify(body) });
    const crd = await cr.json();
    if (!cr.ok || !crd.product) return res.status(502).json({ error: 'Shopify create: ' + JSON.stringify(crd).slice(0, 400) });
    const product = crd.product;
    const variant = product.variants[0];
    const invItem = variant.inventory_item_id;

    // Локация и выставление остатка
    const locRes = await fetch(`https://${shop}/admin/api/2024-04/locations.json`, { headers });
    const locationId = (await locRes.json()).locations?.[0]?.id;
    let invResult = null;
    if (locationId && invItem) {
      // привязать товар к локации (если ещё не привязан), затем выставить остаток
      await fetch(`https://${shop}/admin/api/2024-04/inventory_levels/connect.json`, {
        method: 'POST', headers, body: JSON.stringify({ location_id: locationId, inventory_item_id: invItem })
      }).catch(() => {});
      const setRes = await fetch(`https://${shop}/admin/api/2024-04/inventory_levels/set.json`, {
        method: 'POST', headers, body: JSON.stringify({ location_id: locationId, inventory_item_id: invItem, available: Number(qty) || 0 })
      });
      invResult = await setRes.json().catch(() => null);
    }

    console.log(`🆕 Shopify товар создан: ${title} (${barcode}) €${Number(price).toFixed(2)} qty ${qty}`);
    res.json({
      ok: true,
      productId: product.id,
      variantId: variant.id,
      inventoryItemId: invItem,
      handle: product.handle,
      status: product.status,
      hasImage: images.length > 0,
      available: invResult && invResult.inventory_level ? invResult.inventory_level.available : null,
      adminUrl: `https://admin.shopify.com/store/alagio-2/products/${product.id}`
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/shopify/sync-one', async (req, res) => {
  const tokenData = loadShopifyToken();
  if (!tokenData) return res.status(400).json({ error: 'Shopify не авторизован' });

  const { barcode } = req.query;
  if (!barcode) return res.status(400).json({ error: 'Укажите ?barcode=...' });

  const { shop, token } = tokenData;
  const headers = { 'X-Shopify-Access-Token': token, 'Content-Type': 'application/json' };

  try {
    // Надёжный поиск по ШК через GraphQL
    const variant = await findVariantByBarcode(shop, token, barcode);
    if (!variant) {
      return res.json({ ok: false, message: `Штрихкод ${barcode} не найден в Shopify` });
    }

    // Получаем location
    const locRes = await fetch(`https://${shop}/admin/api/2024-04/locations.json`, { headers });
    const locData = await locRes.json();
    const locationId = locData.locations?.[0]?.id;

    // Текущий остаток
    const invRes = await fetch(
      `https://${shop}/admin/api/2024-04/inventory_levels.json?inventory_item_ids=${variant.inventory_item_id}&location_ids=${locationId}`,
      { headers }
    );
    const invData = await invRes.json();
    const currentQty = invData.inventory_levels?.[0]?.available ?? '?';

    // Считаем сводные остатки (склад + магазин)
    const inv = loadInventory();
    const shopStockData = loadShopStock();
    const warehouseQty = inv.filter(i => String(i.barcode) === String(barcode)).reduce((s, i) => s + i.qty, 0);
    const shopQty = shopStockData.filter(i => String(i.barcode) === String(barcode)).reduce((s, i) => s + (i.shopQty||0), 0);
    const newQty = warehouseQty + shopQty;

    res.json({
      ok: true,
      barcode,
      variantTitle: variant.title,
      productId: variant.product_id,
      currentQtyShopify: currentQty,
      newQtyWarehouse: newQty,
      warehouseQty,
      shopQty,
      willChange: currentQty !== newQty,
      message: `Текущий остаток в Shopify: ${currentQty} → Новый: ${newQty} (склад: ${warehouseQty} + магазин: ${shopQty})`
    });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// Применить синхронизацию одного штрихкода
app.get('/api/shopify/sync-one/apply', async (req, res) => {
  const tokenData = loadShopifyToken();
  if (!tokenData) return res.status(400).json({ error: 'Shopify не авторизован' });

  const { barcode } = req.query;
  if (!barcode) return res.status(400).json({ error: 'Укажите ?barcode=...' });

  const { shop, token } = tokenData;
  const headers = { 'X-Shopify-Access-Token': token, 'Content-Type': 'application/json' };

  try {
    const variant = await findVariantByBarcode(shop, token, barcode);
    if (!variant) return res.json({ ok: false, message: 'Не найден в Shopify' });
    const locRes = await fetch(`https://${shop}/admin/api/2024-04/locations.json`, { headers });
    const locationId = (await locRes.json()).locations?.[0]?.id;

    const inv = loadInventory();
    const shopStockData = loadShopStock();
    const warehouseQty = inv.filter(i => String(i.barcode) === String(barcode)).reduce((s, i) => s + i.qty, 0);
    const shopQty = shopStockData.filter(i => String(i.barcode) === String(barcode)).reduce((s, i) => s + (i.shopQty||0), 0);
    const newQty = warehouseQty + shopQty;

    const setRes = await fetch(`https://${shop}/admin/api/2024-04/inventory_levels/set.json`, {
      method: 'POST', headers,
      body: JSON.stringify({ location_id: locationId, inventory_item_id: variant.inventory_item_id, available: newQty })
    });
    const setData = await setRes.json();

    if (setData.inventory_level) {
      res.json({ ok: true, barcode, newQty, message: `✅ Обновлено! Остаток: ${newQty}` });
    } else {
      res.json({ ok: false, error: setData });
    }
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// Проверить штрихкоды — что найдётся в Shopify (без изменений)
app.get('/api/shopify/check', async (req, res) => {
  const tokenData = loadShopifyToken();
  if (!tokenData) return res.status(400).json({ error: 'Shopify не авторизован' });

  const { shop, token } = tokenData;
  const headers = { 'X-Shopify-Access-Token': token, 'Content-Type': 'application/json' };

  // Берём все штрихкоды из инвентаря
  const inv = loadInventory();
  const barcodeQty = {};
  inv.forEach(item => {
    if (item.barcode && item.qty > 0) {
      barcodeQty[item.barcode] = (barcodeQty[item.barcode] || 0) + item.qty;
    }
  });

  const results = [];
  let found = 0, notFound = 0;

  for (const [barcode, qty] of Object.entries(barcodeQty)) {
    try {
      const variant = await findVariantByBarcode(shop, token, barcode);

      if (variant) {
        // Получаем текущий остаток
        const invRes = await fetch(
          `https://${shop}/admin/api/2024-04/inventory_levels.json?inventory_item_ids=${variant.inventory_item_id}`,
          { headers }
        );
        const invData = await invRes.json();
        const currentQty = invData.inventory_levels?.[0]?.available ?? '?';

        results.push({
          barcode,
          productTitle: variant.title,
          currentQtyShopify: currentQty,
          newQtyWarehouse: qty,
          willChange: currentQty !== qty
        });
        found++;
      } else {
        results.push({ barcode, status: 'NOT FOUND IN SHOPIFY', newQtyWarehouse: qty });
        notFound++;
      }
    } catch(e) {
      results.push({ barcode, status: 'ERROR', detail: e.message });
    }
  }

  res.json({
    summary: { total: Object.keys(barcodeQty).length, found, notFound },
    results
  });
});

// Синхронизировать остатки в Shopify по штрихкоду
app.post('/api/shopify/sync', async (req, res) => {
  const tokenData = loadShopifyToken();
  if (!tokenData) return res.status(400).json({ error: 'Shopify не авторизован. Пройдите /auth/shopify' });

  const { shop, token } = tokenData;
  const { items } = req.body; // [{ barcode, qty }]

  if (!items || !items.length) return res.status(400).json({ error: 'No items' });

  const headers = {
    'X-Shopify-Access-Token': token,
    'Content-Type': 'application/json'
  };

  const results = [];
  let synced = 0, errors = 0;

  // Получаем location_id один раз
  const locRes = await fetch(`https://${shop}/admin/api/2024-04/locations.json`, { headers });
  const locData = await locRes.json();
  const locationId = locData.locations?.[0]?.id;
  if (!locationId) return res.status(400).json({ error: 'No location found' });

  // Задержка между запросами чтобы не словить throttling
  const delay = ms => new Promise(r => setTimeout(r, ms));

  for (const item of items) {
    try {
      // Ищем вариант по штрихкоду через GraphQL (надёжно при любом размере каталога)
      const variant = await findVariantByBarcode(shop, token, item.barcode);

      if (!variant) {
        results.push({ barcode: item.barcode, status: 'not_found' });
        errors++;
        await delay(100);
        continue;
      }

      // Обновляем количество
      const setRes = await fetch(`https://${shop}/admin/api/2024-04/inventory_levels/set.json`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          location_id: locationId,
          inventory_item_id: variant.inventory_item_id,
          available: item.qty
        })
      });

      if (setRes.status === 429) {
        const retryAfter = parseFloat(setRes.headers.get('Retry-After') || '2');
        console.log(`⏳ Rate limit на set — ждём ${retryAfter}с`);
        await delay(retryAfter * 1000 + 500);
        // Повторная попытка
        const setRes2 = await fetch(`https://${shop}/admin/api/2024-04/inventory_levels/set.json`, {
          method: 'POST', headers,
          body: JSON.stringify({ location_id: locationId, inventory_item_id: variant.inventory_item_id, available: item.qty })
        });
        if (setRes2.ok) { synced++; results.push({ barcode: item.barcode, qty: item.qty, status: 'ok' }); continue; }
        errors++;
        results.push({ barcode: item.barcode, status: 'throttled' });
        continue;
      }

      const setData = await setRes.json();
      if (setData.inventory_level) {
        results.push({ barcode: item.barcode, qty: item.qty, status: 'ok' });
        synced++;
      } else {
        results.push({ barcode: item.barcode, status: 'error', detail: JSON.stringify(setData) });
        errors++;
      }

      // Пауза между запросами — 600ms чтобы не превышать 2 req/sec лимит Shopify
      await delay(600);

    } catch(e) {
      results.push({ barcode: item.barcode, status: 'exception', detail: e.message });
      errors++;
    }
  }

  // Сохраняем успешно синхронизированные значения как "последние отправленные"
  const qtyUpdate = {};
  results.filter(r => r.status === 'ok').forEach(r => {
    qtyUpdate[r.barcode] = r.qty;
  });
  if (Object.keys(qtyUpdate).length > 0) {
    const current = loadQty();
    Object.assign(current, qtyUpdate);
    saveQty(current);
  }

  console.log(`📦 Shopify sync: ${synced} обновлено, ${errors} ошибок`);
  res.json({ ok: true, synced, errors, results });
});

// Debug: сколько вариантов с этим штрихкодом
// ══════════════ ЭКСПОРТНЫЕ ДОКУМЕНТЫ (Инвойс + DLE) для заказов вне ЕС ══════════════
const STAMP_DATA_URI = (() => {
  try { const p = path.join(__dirname, 'stamp.png'); if (fs.existsSync(p)) return 'data:image/png;base64,' + fs.readFileSync(p).toString('base64'); } catch (e) {}
  return '';
})();
const INVOICE_COUNTER_FILE = path.join(DATA_DIR, 'invoice_counter.json');
function loadInvoiceCounter() { try { return JSON.parse(fs.readFileSync(INVOICE_COUNTER_FILE, 'utf8')); } catch (e) { const seed = { '2026': 72 }; saveInvoiceCounter(seed); return seed; } }
function saveInvoiceCounter(c) { try { fs.writeFileSync(INVOICE_COUNTER_FILE, JSON.stringify(c, null, 2)); } catch (e) {} }
const EU_CC = new Set(['AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IE','IT','LV','LT','LU','MT','NL','PL','PT','RO','SK','SI','ES','SE']);
const CC_IT = { CH:'Svizzera', GB:'Regno Unito', UK:'Regno Unito', US:'Stati Uniti', NO:'Norvegia', UA:'Ucraina', AE:'Emirati Arabi Uniti', CA:'Canada', AU:'Australia', JP:'Giappone', CN:'Cina', KR:'Corea del Sud', SG:'Singapore', IL:'Israele', TR:'Turchia', RS:'Serbia', AL:'Albania', ME:'Montenegro', MK:'Macedonia del Nord', BA:'Bosnia ed Erzegovina', IS:'Islanda', LI:'Liechtenstein', HK:'Hong Kong', TW:'Taiwan', TH:'Thailandia', SA:'Arabia Saudita', QA:'Qatar', KW:'Kuwait', MX:'Messico', BR:'Brasile', NZ:'Nuova Zelanda', IN:'India', GE:'Georgia', AM:'Armenia', AZ:'Azerbaigian', KZ:'Kazakistan', MD:'Moldavia' };
function _ccIt(cc) { cc = String(cc || '').toUpperCase(); return CC_IT[cc] || cc; }
function _htmlToPlain(h) { return String(h || '').replace(/<\s*br\s*\/?>/gi, ' - ').replace(/<\/p>\s*<p[^>]*>/gi, ' - ').replace(/<[^>]+>/g, '').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s*-\s*/g, ' - ').replace(/\s+/g, ' ').trim(); }
function _esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

async function assembleDocData(order) {
  const td = loadShopifyToken(); if (!td) throw new Error('Shopify не авторизован');
  const { shop, token } = td; const H = { 'X-Shopify-Access-Token': token };
  const r = await fetch(`https://${shop}/admin/api/2024-04/orders/${order.shopifyId}.json`, { headers: H });
  if (!r.ok) throw new Error('Shopify order ' + r.status);
  const o = (await r.json()).order || {};
  const descCache = {};
  async function desc(pid) {
    if (!pid) return '';
    if (descCache[pid] !== undefined) return descCache[pid];
    try { const pr = await fetch(`https://${shop}/admin/api/2024-04/products/${pid}.json`, { headers: H }); if (pr.ok) { const p = (await pr.json()).product || {}; descCache[pid] = _htmlToPlain(p.body_html || ''); return descCache[pid]; } } catch (e) {}
    descCache[pid] = ''; return '';
  }
  // Для США указываем страну происхождения (Made in Italy) и HS-код — требование таможни CBP.
  const ccUS = String((order.shippingAddress || {}).countryCode || '').toUpperCase() === 'US';
  const hs = String(order.hsCode || '').trim();
  const origin = String(order.origin || '').trim() || 'China'; // по умолчанию China, можно переопределить у заказа
  const items = [];
  for (const li of (o.line_items || [])) {
    const d = await desc(li.product_id);
    const size = li.variant_title || '';
    const style = String(li.title || '').trim().split(/\s+/)[0] || '';
    let description = d ? d.toUpperCase() : '';
    if (size) description = (description ? description + ' - ' : '') + 'SIZE ' + size;
    if (ccUS) {
      description = (description ? description + ' - ' : '') + 'MADE IN ' + origin.toUpperCase();
      if (hs) description += ' - HS ' + hs;
    }
    items.push({ style, title: li.title, description, qty: li.quantity || 1, size, price: parseFloat(li.price || '0') });
  }
  const dc = (o.discount_codes && o.discount_codes[0]) || null;
  const da = (o.discount_applications && o.discount_applications[0]) || null;
  const discount = dc ? { code: dc.code, amount: parseFloat(dc.amount || '0'), pct: (da && da.value_type === 'percentage') ? parseFloat(da.value) : null } : null;
  const shipping = parseFloat((o.shipping_lines && o.shipping_lines[0] && o.shipping_lines[0].price) || '0');
  const total = parseFloat(o.total_price || '0');
  const sa = order.shippingAddress || {};
  const name = ((sa.firstName || '') + ' ' + (sa.lastName || '')).trim() || order.customer || '';
  const addr = [sa.address1, sa.address2].filter(Boolean).join(' ');
  const recipient = `${name} - ${addr}, ${sa.zip || ''} ${sa.city || ''}, ${_ccIt(sa.countryCode)}`.replace(/\s+/g, ' ').replace(/\s+,/g, ',').trim();
  const dt = order.fedex && order.fedex.createdAt ? new Date(order.fedex.createdAt) : new Date();
  const dateStr = `${String(dt.getDate()).padStart(2, '0')}.${String(dt.getMonth() + 1).padStart(2, '0')}.${dt.getFullYear()}`;
  return { orderName: String(order.shopifyOrderName || order.id).replace('#', ''), items, discount, shipping, total, recipient, name, dateStr, year: dt.getFullYear() };
}

function ensureInvoiceNo(order, year) {
  if (order.invoiceNo) return order.invoiceNo;
  const c = loadInvoiceCounter();
  const next = (parseInt(c[year] || 0, 10)) + 1;
  c[year] = next; saveInvoiceCounter(c);
  order.invoiceNo = `${next}/${year}`;
  const orders = loadOrders(); const idx = orders.findIndex(o => o.id === order.id);
  if (idx >= 0) { orders[idx].invoiceNo = order.invoiceNo; saveOrders(orders); }
  return order.invoiceNo;
}

function renderDocsHTML(d, invNo) {
  const money = n => '€ ' + (Number(n) || 0).toFixed(2).replace('.', ',');
  const totalQty = d.items.reduce((s, i) => s + (i.qty || 0), 0);
  const rows = d.items.map(it => `<tr><td class="c b">${_esc(it.style)}</td><td class="desc">${_esc(it.description || it.title)}</td><td class="c">${it.qty}</td><td class="r">${money(it.price)}</td><td class="r">${money(it.price * it.qty)}</td></tr>`).join('')
    + (d.discount ? `<tr><td></td><td class="c">Sconto ${_esc(d.discount.code)}${d.discount.pct ? ' - ' + d.discount.pct + '%' : ''}</td><td></td><td class="r">-${money(d.discount.amount)}</td><td class="r">-${money(d.discount.amount)}</td></tr>` : '')
    + (d.shipping ? `<tr><td></td><td class="c">SHIPPING COST</td><td></td><td class="r">${money(d.shipping)}</td><td class="r">${money(d.shipping)}</td></tr>` : '');
  const invoice = `
  <section class="page invoice">
    <div class="hdr"><div><div class="co">ALAGIO SRL</div><div>Corso Lodi 3 - 20135 Milano / Milan - Italia / Italy</div><div><b>P.IVA ( VAT ) 14393450961</b></div><div>info@alagio.it</div></div>
      <div class="meta"><table><tr><td><b>Fattura N.</b><br><span class="s">(Invoice N.)</span></td><td class="u">${_esc(invNo)}</td></tr><tr><td><b>Bolla N.</b><br><span class="s">(Tr document n.)</span></td><td class="u"></td></tr><tr><td><b>Ordine N.</b><br><span class="s">(Order n.)</span></td><td class="u">${_esc(d.orderName)}</td></tr></table></div></div>
    <div class="date">Milano ${_esc(d.dateStr)}</div>
    <table class="addr"><tr><th>Spett.le (honourable)</th><th>Destinazione merce (destination of goods)</th></tr><tr><td>${_esc(d.recipient)}</td><td>${_esc(d.recipient)}</td></tr></table>
    <div class="branded">ALL SHOES ARE BRANDED "ALAGIO"</div>
    <table class="items"><thead><tr><th>Codice<br>(Style)</th><th>Descrizione ( Description )</th><th>Qta'<br>(Qty)/Paia</th><th>Prezzo<br>(Price)</th><th>Totale, EUR<br>(Total, EUR)</th></tr></thead>
      <tbody>${rows}<tr class="tot"><td colspan="2">Totale ordine (Total order)</td><td class="c">${totalQty}</td><td></td><td class="r">${money(d.total)}</td></tr></tbody></table>
    <div class="exempt">Non imponibile ART.8 c. 1/A DPR 633/73 (exempt due to ART.8 c. 1/A DPR 633/73)</div>
    <table class="grand"><tr><td><b>Totale Fattura ( Total Invoice )</b></td><td class="r"><b>${money(d.total)}</b></td></tr></table>
    <div class="bank">Bank details<br>Beneficiary: ALAGIO SRL<br>Bank: INTESA SAN PAOLO<br>Filiale: Piazzale Medaglie d'Oro 3, 20135 Milano<br>SWIFT / BIC: BCITITMM<br>IBAN: IT38R0306909471100000064667</div>
    <div class="invsign"><img class="stamp" src="${STAMP_DATA_URI}"></div>
  </section>`;

  const dle = `
  <section class="page dle">
    <div class="dhdr"><b>ALAGIO SRL</b> - Corso Lodi 3, 20135 Milano(MI) – Italia - P.IVA / C.F. : 14393450961 PEC: alagiosrl@legalmail.it</div>
    <h2>DICHIARAZIONE DI LIBERA ESPORTAZIONE</h2>
    <p><b>Ditta:</b> ALAGIO Srl - Corso Lodi 3, 20135 Milano ( MI ), Italia <b>P. Iva</b> 14393450961</p>
    <p><b>Il/la sottoscritto/a:</b> Daria Golevko <b>in qualità di:</b> Legale Rappresentante Alagio Srl</p>
    <p>In riferimento alla <b>fattura/e n. ${_esc(invNo)} del ${_esc(d.dateStr)}</b></p>
    <p class="it"><b>Dichiara sotto la propria responsabilità che la merce descritta nella documentazione suindicata:</b></p>
    ${[
      ['DICHIARAZIONE DI WASHINGTON (Y900)', 'non rientra tra quelle protette dalla Convenzione di Washington, in conformità al Reg. (CE) 338/97 e successive modifiche, relativo alla protezione di specie della flora e fauna selvatiche.'],
      ['DICHIARAZIONE PER DUPLICE USO (Y901)', 'non rientra nell’elenco dei beni previsti dal Reg. (UE) 2021/821 e successive modifiche che istituisce un regime comunitario di controllo delle esportazioni di prodotti e tecnologie a duplice uso (Dual Use) e pertanto destinata ad uso civile.'],
      ['DICHIARAZIONE PER L’OZONO (Y792 – Y784)', 'non è soggetta a presentazione di licenza di esportazione per sostanze che riducono lo stato di ozono e in contenitori diversi da quelli soggetti ai divieti di importazione/esportazione, in conformità al Reg. (UE) 2024/590 e successive modifiche.'],
      ['DICHIARAZIONE PER GAS FLUORURATI AD EFFETTO SERRA (Y160)', 'non rientra nell’elenco dei beni previsti dal Reg. (UE) 2024/573 e successive modifiche relativo all’esportazione di gas fluorurati a effetto serra e di prodotti e apparecchiature che contengono tali gas o il cui funzionamento dipende da tali gas'],
      ['DICHIARAZIONE PER BENI CULTURALI (Y903)', 'non rientra nell’elenco dei beni previsti dal Reg. (CE) 116/2009 e successive modifiche relativo all’esportazione di beni culturali.'],
      ['DICHIARAZIONE PER MERCE CHE POTREBBE ESSERE UTILIZZATA PER LA PENA DI MORTE, LA TORTURA O PER ALTRI TRATTAMENTI O PENE CRUDELI, INUMANE O DEGRADANTI (Y904 - Y906)', 'non rientra nell’elenco dei beni previsti dal Reg. (UE) 2019/125 e successive modifiche.'],
      ['DICHIARAZIONE PER PRECURSORI DI DROGHE (CAD 3249)', 'non è contemplata dal Reg. (CE) 111/2005 recante norme per il controllo del commercio dei precursori di droghe'],
      ['DICHIARAZIONE PER SOSTANZE CHIMICHE PERICOLOSE (Y916 - Y917 – Y919)', 'non è soggetta alle disposizioni del Reg. (UE) 649/2012 recante disposizioni in materia di esportazioni e importazioni di sostanze chimiche pericolose.'],
      ['DICHIARAZIONE PER PELLICCE DI CANI E GATTI (Y922)', 'non consiste in pellicce di cane e di gatto e di prodotti che le contengono, in conformità al Reg. (CE) 1523/07 e successive modifiche che ne vieta la commercializzazione, l’importazione e l’esportazione.'],
      ['DICHIARAZIONE PER DERIVATI FOCA (Y032)', 'non consiste in prodotti derivati dalla foca in conformità al Reg. (CE) 1007/2009 e successive modifiche.'],
      ['DICHIARAZIONE PER SPEDIZIONI DI RIFIUTI (Y923)', 'non rientra nei prodotti soggetti alle disposizioni del Reg. (CE) 1013/2006 e successive modifiche.'],
      ['DICHIARAZIONE SUL MERCURIO (Y924)', 'non rientra nell’ambito di applicazione del Reg. (UE) 2017/852 e successive modifiche.'],
      ['DICHIARAZIONE PER PESCA (Y927)', 'non è contemplata da Reg. (CE) 1005/2008 (per prevenire ed eliminare la pesca illegale non dichiarata e non regolamentata).'],
      ['DICHIARAZIONE PER PRODOTTI BIOLOGICI (Y929)', 'non rientra nell\'ambito di applicazione del Reg. (UE) 2018/848 e successive modifiche.'],
      ['DICHIARAZIONE PER ARMI DA FUOCO, LORO PARTI E COMPONENTI E MUNIZIONI (Y934)', 'non è soggetta alle disposizioni del Reg. (UE) 258/2012 e successive modifiche.']
    ].map(x => `<div class="decl"><div class="dt">${x[0]}</div><div>${x[1]}</div></div>`).join('')}
    <div class="decl"><div class="dt">DICHIARAZIONE PER MERCE DESTINATA IN UNO DEI PAESI SOTTO INDICATI</div><div>(Y707 - Y718 - Y801 - Y809 - Y821 - Y822 - Y832 - Y876 - Y918 - Y920 - Y921 - Y935 - Y939 - Y944 - Y948 - Y949 - Y952 - Y953 - da Y957 a Y967 - Y970 - Y971 - Y984 - Y987 – da Y993 a Y998) non rientra nell’elenco dei beni previsti dai seguenti regolamenti e decisioni dell’Unione Europea, incluse tutte le loro successive modifiche e attuazioni:<br>
    Reg. (CE) 147/2003 relativo a misure restrittive nei confronti della Somalia;<br>Reg. (CE) 314/2004 concernente misure restrittive nei confronti dello Zimbabwe;<br>Reg. (UE) 2017/1509 concernente misure restrittive nei confronti della Corea del Nord;<br>Reg. (UE) 401/2013 concernente misure restrittive nei confronti del Myanmar;<br>Reg. (UE) 2016/44 concernente misure restrittive nei confronti della Libia;<br>Reg. (UE) 36/2012 concernente misure restrittive nei confronti della Siria;<br>Reg. (UE) 267/2012 concernente misure restrittive nei confronti dell’Iran;<br>Reg. (UE) 1210/2003 concernente misure restrittive nei confronti dell’Iraq;<br>Reg. (UE) 747/2014 concernente misure restrittive nei confronti del Sudan;<br>Reg. (UE) 269/2014 e la Decisione 2014/145/PESC concernenti misure restrittive relative ad azioni che compromettono o minacciano l’integrità territoriale, la sovranità e l’indipendenza dell’Ucraina;<br>Reg. (UE) 692/2014 e la Decisione 2014/386/PESC concernente restrizioni sulle merci originarie della Crimea o Sebastopoli;<br>Reg. (UE) 2022/263 e la Decisione (PESC) 2022/266 concernenti misure restrittive in risposta al riconoscimento, all’occupazione o all’annessione illegali da parte della Federazione russa di alcune zone dell’Ucraina non controllate dal governo;<br>Reg. (UE) 833/2014 e la Decisione 2014/512 concernenti misure restrittive in considerazione delle azioni della Russia che destabilizzano la situazione in Ucraina;<br>Reg. (CE) 765/2006 e la Decisione 2012/642/PESC concernenti misure restrittive in considerazione della situazione in Bielorussia e del coinvolgimento della Bielorussia nell’aggressione russa nei confronti dell’Ucraina.</div></div>
    <div class="decl"><div class="dt">CLAUSOLA "NO RUSSIA" (Y227) + "NO BIELORUSSIA" (Y230)</div><div>In conformità ai Regolamenti (UE) 833/2014 (Russia) e 765/2006 (Bielorussia), si attesta che:<br>1. Per la Russia: Per i beni elencati negli allegati XI, XX, XXXV e XL del Regolamento (UE) 833/2014, nonché per le armi da fuoco e munizioni specificate nell'Allegato I del Regolamento (UE) 258/2012, sono state adottate tutte le misure necessarie per prevenire la riesportazione o l'uso in Russia.<br>2. Per la Bielorussia: Per i beni e le tecnologie elencati negli allegati XVI, XVII, XXVIII e XXX del Regolamento (CE) 765/2006, inclusi quelli indicati nell'Allegato I del Regolamento (UE) 258/2012, sono state adottate tutte le misure necessarie per prevenire la riesportazione o l'uso in Bielorussia.</div></div>
    <p class="it">Il sottoscritto solleva il dichiarante ed i suoi incaricati da ogni responsabilità derivanti dall’espletamento delle formalità doganali legate al presente documento, qualora, vengano fornite informazioni incomplete o non veritiere.</p>
    <p>Milano, ${_esc(d.dateStr)}</p>
    <div class="sign"><div>Timbro e firma del rappresentante<br>Daria Golevko</div><img class="stamp" src="${STAMP_DATA_URI}"></div>
  </section>`;

  return `<!DOCTYPE html><html lang="it"><head><meta charset="utf-8"><title>Documenti ordine ${_esc(d.orderName)}</title>
  <style>
    *{box-sizing:border-box} body{margin:0;font-family:Arial,Helvetica,sans-serif;color:#111;font-size:12px;background:#f0f0f0}
    .page{background:#fff;width:210mm;min-height:297mm;margin:10px auto;padding:16mm 14mm;position:relative}
    .toolbar{position:sticky;top:0;background:#222;color:#fff;padding:8px 14px;display:flex;gap:10px;align-items:center;z-index:9}
    .toolbar button{font-size:13px;padding:6px 14px;border:0;border-radius:6px;cursor:pointer;background:#3b82f6;color:#fff}
    @media print{ body{background:#fff} .toolbar{display:none} .page{margin:0;width:auto;min-height:auto;padding:14mm 12mm;page-break-after:always} .page:last-child{page-break-after:auto} }
    .invoice .hdr{display:flex;justify-content:space-between}
    .invoice .co{font-weight:bold;font-size:14px}
    .invoice .meta table{border-collapse:collapse} .invoice .meta td{padding:2px 6px;vertical-align:top;font-size:11px} .invoice .meta .u{border-bottom:1px solid #000;min-width:90px;text-align:center;font-weight:bold} .invoice .meta .s{font-weight:normal;font-size:10px;color:#444}
    .invoice .date{margin:14px 0 4px;font-size:13px}
    table.addr{width:100%;border-collapse:collapse;margin-top:2px} table.addr th{border:1px solid #000;background:#eee;text-align:left;padding:3px 6px;font-size:11px;width:50%} table.addr td{border:1px solid #000;padding:8px 6px;vertical-align:top;height:40px}
    .branded{text-align:center;font-weight:bold;margin:10px 0 0;border:1px solid #000;border-bottom:0;padding:5px}
    table.items{width:100%;border-collapse:collapse} table.items th,table.items td{border:1px solid #000;padding:5px 6px} table.items th{background:#eee;font-size:10px;text-align:center}
    table.items td.c{text-align:center} table.items td.r{text-align:right;white-space:nowrap} table.items td.b{font-weight:bold} td.desc{font-size:11px}
    table.items tr.tot td{font-weight:bold}
    .exempt{border:1px solid #000;border-top:0;padding:5px 6px;font-size:11px}
    table.grand{width:100%;border-collapse:collapse} table.grand td{border:1px solid #000;padding:7px 6px;font-size:13px} table.grand td.r{text-align:right}
    .bank{margin-top:16px;font-size:10px;color:#333;line-height:1.5}
    .stamp{position:absolute;width:52mm;opacity:.95}
    .invoice .invsign{text-align:right;margin-top:16mm;padding-right:6mm}
    .invoice .invsign .stamp{position:static;display:inline-block;width:52mm}
    .dle{font-size:10px;line-height:1.35} .dhdr{font-size:10px;border-bottom:1px solid #999;padding-bottom:4px} .dle h2{text-align:center;font-size:12px;margin:12px 0}
    .dle p{margin:6px 0} .dle .it{font-style:italic;font-weight:bold} .decl{margin:7px 0} .decl .dt{font-weight:bold}
    .dle .sign{margin-top:26px;position:relative;min-height:40mm} .dle .sign>div{margin-left:52%} .dle .sign .stamp{left:48%;top:8px}
    #docpages .invoice{page-break-after:always}
  </style></head>
  <body>
    <div class="toolbar"><button onclick="window.print()">🖨 Печать</button><button onclick="dlPdf(this)">💾 Скачать PDF</button><span>Инвойс + DLE · заказ #${_esc(d.orderName)} · фактура ${_esc(invNo)}</span></div>
    <div id="docpages">${invoice}${invoice}${dle}</div>
    <script src="https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js"><\/script>
    <script>
    function dlPdf(btn){
      var el=document.getElementById('docpages');
      var name=${JSON.stringify('Alagio_fattura_' + String(invNo).replace('/', '-') + '_ord-' + d.orderName + '.pdf')};
      if(!window.html2pdf){ alert('Библиотека PDF не загрузилась — воспользуйтесь кнопкой «Печать» и выберите «Сохранить как PDF».'); return; }
      if(btn){ btn.disabled=true; btn.textContent='⏳ Готовлю PDF...'; }
      html2pdf().set({margin:0,filename:name,image:{type:'jpeg',quality:0.98},html2canvas:{scale:2,useCORS:true,backgroundColor:'#ffffff'},jsPDF:{unit:'mm',format:'a4',orientation:'portrait'},pagebreak:{mode:['css','legacy']}}).from(el).save().then(function(){ if(btn){ btn.disabled=false; btn.textContent='💾 Скачать PDF'; } }).catch(function(){ if(btn){ btn.disabled=false; btn.textContent='💾 Скачать PDF'; } alert('Не удалось собрать PDF — используйте «Печать → Сохранить как PDF».'); });
    }
    <\/script>
  </body></html>`;
}

// Печать документов (инвойс + DLE) по заказу
app.get('/api/docs/:orderId', async (req, res) => {
  try {
    const key = String(req.params.orderId).replace('#', '');
    const orders = loadOrders();
    const order = orders.find(o => o.id === req.params.orderId || String(o.id).replace('#', '') === key || String(o.shopifyOrderName || '').replace('#', '') === key);
    if (!order) return res.status(404).send('Заказ не найден');
    if (!order.shopifyId) return res.status(400).send('У заказа нет Shopify ID — инвойс строится по данным Shopify');
    const data = await assembleDocData(order);
    const invNo = ensureInvoiceNo(order, data.year);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(renderDocsHTML(data, invNo));
  } catch (e) { res.status(500).send('Ошибка генерации документов: ' + (e.message || e)); }
});

// Ручная правка номера фактуры
app.post('/api/orders/:id/invoice-no', (req, res) => {
  const orders = loadOrders();
  const order = orders.find(o => o.id === req.params.id);
  if (!order) return res.status(404).json({ error: 'Not found' });
  const v = String((req.body || {}).invoiceNo || '').trim();
  if (!v) return res.status(400).json({ error: 'empty' });
  order.invoiceNo = v; saveOrders(orders);
  const m = v.match(/^(\d+)\s*\/\s*(\d{4})$/);
  if (m) { const c = loadInvoiceCounter(); const num = parseInt(m[1], 10), yr = m[2]; if (num > (c[yr] || 0)) { c[yr] = num; saveInvoiceCounter(c); } }
  res.json({ ok: true, invoiceNo: v });
});

// Ручная правка HS-кода заказа (для инвойсов в США)
app.post('/api/orders/:id/hs-code', (req, res) => {
  const orders = loadOrders();
  const order = orders.find(o => o.id === req.params.id);
  if (!order) return res.status(404).json({ error: 'Not found' });
  const v = String((req.body || {}).hsCode || '').trim();
  order.hsCode = v; // пустая строка допустима — очистка
  saveOrders(orders);
  res.json({ ok: true, hsCode: v });
});

// Страна происхождения для инвойса США (по умолчанию China, можно переопределить)
app.post('/api/orders/:id/origin', (req, res) => {
  const orders = loadOrders();
  const order = orders.find(o => o.id === req.params.id);
  if (!order) return res.status(404).json({ error: 'Not found' });
  const v = String((req.body || {}).origin || '').trim();
  order.origin = v; // пусто = вернуть к дефолту (China)
  saveOrders(orders);
  res.json({ ok: true, origin: v || 'China' });
});

// Построчные цены заказа из Shopify (для суммы частичного возврата). Порядок = как в Shopify.
app.get('/api/orders/:id/shopify-lines', async (req, res) => {
  const orders = loadOrders();
  const order = orders.find(o => o.id === req.params.id);
  if (!order) return res.status(404).json({ error: 'Not found' });
  if (!order.shopifyId) return res.json({ ok: true, lines: [], currency: 'EUR' }); // не онлайн-заказ
  const tokenData = loadShopifyToken();
  if (!tokenData || !tokenData.token) return res.status(400).json({ error: 'Shopify не авторизован' });
  const { shop, token } = tokenData;
  try {
    const r = await fetch(`https://${shop}/admin/api/2024-04/orders/${order.shopifyId}.json`, { headers: { 'X-Shopify-Access-Token': token } });
    const d = await r.json();
    const ord = d.order || {};
    const lines = (ord.line_items || []).map(x => ({
      title: x.title, variant_title: x.variant_title || '',
      price: parseFloat(x.price || '0'), quantity: x.quantity || 1
    }));
    res.json({ ok: true, currency: ord.currency || 'EUR', lines });
  } catch (e) { res.status(502).json({ error: e.message }); }
});

app.get('/api/shopify/debug-barcode', async (req, res) => {
  const tokenData = loadShopifyToken();
  if (!tokenData) return res.status(400).json({ error: 'Не авторизован' });
  const { shop, token } = tokenData;
  const { barcode } = req.query;
  const headers = { 'X-Shopify-Access-Token': token };
  
  const _v = await findVariantByBarcode(shop, token, barcode);
  const matched = _v ? [_v] : [];

  // Для каждого получаем текущий остаток
  const locRes = await fetch(`https://${shop}/admin/api/2024-04/locations.json`, { headers });
  const locationId = (await locRes.json()).locations?.[0]?.id;
  
  const details = await Promise.all(matched.map(async v => {
    const invRes = await fetch(`https://${shop}/admin/api/2024-04/inventory_levels.json?inventory_item_ids=${v.inventory_item_id}&location_ids=${locationId}`, { headers });
    const invData = await invRes.json();
    return {
      variantId: v.variant_id,
      productId: v.product_id,
      title: v.title,
      inventoryItemId: v.inventory_item_id,
      available: invData.inventory_levels?.[0]?.available ?? '?'
    };
  }));
  
  res.json({ barcode, found: matched.length, details });
});

// ── PWA файлы ──
app.get('/manifest.json', (req, res) => {
  res.sendFile(path.join(__dirname, 'manifest.json'));
});
app.get('/sw.js', (req, res) => {
  res.setHeader('Service-Worker-Allowed', '/');
  res.sendFile(path.join(__dirname, 'sw.js'));
});
app.get('/icon-192.png', (req, res) => {
  res.sendFile(path.join(__dirname, 'icon-192.png'));
});
app.get('/icon-512.png', (req, res) => {
  res.sendFile(path.join(__dirname, 'icon-512.png'));
});

// ════════════════════════════════════════
// API: Прайс-лист
// ════════════════════════════════════════
app.get('/api/pricelist', (req, res) => {
  res.json(loadPriceList());
});

// Полная замена прайса
app.post('/api/pricelist/full', (req, res) => {
  const { prices } = req.body || {};
  if (!prices || typeof prices !== 'object') return res.status(400).json({ error: 'prices required' });
  savePriceList(prices);
  res.json({ ok: true, count: Object.keys(prices).length });
});

// Обновить только присланные позиции
app.post('/api/pricelist/merge', (req, res) => {
  const { prices } = req.body || {};
  if (!prices || typeof prices !== 'object') return res.status(400).json({ error: 'prices required' });
  const current = loadPriceList();
  const merged = { ...current, ...prices };
  savePriceList(merged);
  res.json({ ok: true, count: Object.keys(merged).length });
});

// Очистить прайс
app.delete('/api/pricelist', (req, res) => {
  savePriceList({});
  res.json({ ok: true });
});

// ── Health check ──
app.get('/health', (req, res) => {
  res.json({ ok: true, orders: loadOrders().length, inventory: loadInventory().length, prices: Object.keys(loadPriceList()).length });
});

// ── Telegram proxy endpoint ──
// Определение темы по содержимому — страховка для старых клиентов без topic
function guessTopicFromText(text) {
  const t = (text || '').toUpperCase();
  if (t.includes('ПЕРЕМЕЩЕНИЕ') || t.includes('ОТПРАВЛЕН</B>') || t.includes('ПРИНЯТ') || t.includes('ТОВАР В ПУТИ')) return 'transfer';
  if (t.includes('ПРОДАЖА')) return 'shop_sale';
  if (t.includes('ЗАКАЗ') || t.includes('ВОЗВРАТ')) return 'online';
  return null;
}




// ════════════════════════════════════════
// B2B: оптовые заказы (выставки/шоурум)
// ════════════════════════════════════════
const B2B_CATALOG_FILE = path.join(DATA_DIR, 'b2b_catalog.json');
const B2B_ORDERS_FILE = path.join(DATA_DIR, 'b2b_orders.json');

function loadB2bCatalog() {
  try { return JSON.parse(fs.readFileSync(B2B_CATALOG_FILE, 'utf8')); } catch { return []; }
}
function saveB2bCatalog(d) { fs.writeFileSync(B2B_CATALOG_FILE, JSON.stringify(d, null, 2)); }
function loadB2bOrders() {
  try { return JSON.parse(fs.readFileSync(B2B_ORDERS_FILE, 'utf8')); } catch { return []; }
}
function saveB2bOrders(d) { fs.writeFileSync(B2B_ORDERS_FILE, JSON.stringify(d, null, 2)); }

app.get('/api/b2b/catalog', (req, res) => res.json(loadB2bCatalog()));
app.post('/api/b2b/catalog', (req, res) => {
  if (!Array.isArray(req.body)) return res.status(400).json({ error: 'Expected array' });
  saveB2bCatalog(req.body);
  console.log(`🤝 B2B каталог сохранён: ${req.body.length} позиций`);
  res.json({ ok: true, count: req.body.length });
});

app.get('/api/b2b/orders', (req, res) => res.json(loadB2bOrders()));

// Сохранение ОДНОГО заказа (безопасно при работе двух людей одновременно)
app.post('/api/b2b/order', (req, res) => {
  const order = req.body;
  if (!order || !order.id) return res.status(400).json({ error: 'Expected order with id' });
  const orders = loadB2bOrders();
  const idx = orders.findIndex(o => o.id === order.id);
  if (idx >= 0) orders[idx] = order; else orders.push(order);
  saveB2bOrders(orders);
  console.log(`🤝 B2B заказ сохранён: ${order.id} (${order.customer?.company || '—'})`);
  res.json({ ok: true, count: orders.length });
});

app.post('/api/b2b/order/delete', (req, res) => {
  const { id } = req.body || {};
  if (!id) return res.status(400).json({ error: 'Expected id' });
  let orders = loadB2bOrders();
  orders = orders.filter(o => o.id !== id);
  saveB2bOrders(orders);
  console.log(`🤝 B2B заказ удалён: ${id}`);
  res.json({ ok: true, count: orders.length });
});
app.post('/api/b2b/orders', (req, res) => {
  if (!Array.isArray(req.body)) return res.status(400).json({ error: 'Expected array' });
  saveB2bOrders(req.body);
  console.log(`🤝 B2B заказы сохранены: ${req.body.length}`);
  res.json({ ok: true, count: req.body.length });
});

// ════════════════════════════════════════
// FEDEX ИНТЕГРАЦИЯ (Ship + Pickup)
// ════════════════════════════════════════
const FEDEX_API_KEY = process.env.FEDEX_API_KEY || '';
const FEDEX_SECRET_KEY = process.env.FEDEX_SECRET_KEY || '';
// Отдельный проект FedEx для трекинга (Basic Integrated Visibility). Если не заданы — используем основной ключ.
const FEDEX_TRACK_API_KEY = process.env.FEDEX_TRACK_API_KEY || '';
const FEDEX_TRACK_SECRET_KEY = process.env.FEDEX_TRACK_SECRET_KEY || '';
const FEDEX_ACCOUNT = process.env.FEDEX_ACCOUNT_NUMBER || '';
const FEDEX_BASE = process.env.FEDEX_ENV === 'production'
  ? 'https://apis.fedex.com'
  : 'https://apis-sandbox.fedex.com';

const LABELS_DIR = path.join(DATA_DIR, 'labels');
if (!fs.existsSync(LABELS_DIR)) fs.mkdirSync(LABELS_DIR, { recursive: true });

// Три адреса отправки по источнику позиций
const FEDEX_SENDERS = {
  shop: {
    label: 'Магазин',
    contact: { personName: 'Maria Luneva', phoneNumber: process.env.FEDEX_PHONE_SHOP || '393333453828', companyName: 'Alagio' },
    address: { streetLines: ['Via Palermo 21'], city: 'Milano', postalCode: '20121', countryCode: 'IT' }
  },
  showroom: {
    label: 'Шоурум',
    contact: { personName: 'Maria Luneva', phoneNumber: process.env.FEDEX_PHONE_SHOWROOM || '393333453828', companyName: 'Alagio' },
    address: { streetLines: ['Corso Lodi 3'], city: 'Milano', postalCode: '20135', countryCode: 'IT' }
  },
  warehouse: {
    label: 'Склад',
    contact: { personName: 'Markin Kirill', phoneNumber: process.env.FEDEX_PHONE_WAREHOUSE || '393333453828', companyName: 'Alagio' },
    address: { streetLines: ['Via Castelfidardo 19'], city: 'Lodi', postalCode: '26900', countryCode: 'IT' }
  }
};

// OAuth токен с кэшем
let _fedexToken = null;
let _fedexTokenExp = 0;
async function getFedexToken() {
  if (_fedexToken && Date.now() < _fedexTokenExp - 60000) return _fedexToken;
  if (!FEDEX_API_KEY || !FEDEX_SECRET_KEY) {
    throw new Error(`FedEx ключи не заданы в Railway Variables (API_KEY: ${FEDEX_API_KEY ? 'есть' : 'НЕТ'}, SECRET_KEY: ${FEDEX_SECRET_KEY ? 'есть' : 'НЕТ'})`);
  }
  const params = new URLSearchParams();
  params.append('grant_type', 'client_credentials');
  params.append('client_id', FEDEX_API_KEY.trim());
  params.append('client_secret', FEDEX_SECRET_KEY.trim());
  const r = await fetch(`${FEDEX_BASE}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString()
  });
  const d = await r.json();
  if (!d.access_token) throw new Error('FedEx OAuth: ' + JSON.stringify(d).slice(0, 300));
  _fedexToken = d.access_token;
  _fedexTokenExp = Date.now() + (d.expires_in || 3600) * 1000;
  console.log('🚚 FedEx OAuth токен получен');
  return _fedexToken;
}

// Отдельный OAuth-токен для трекинга (проект Basic Integrated Visibility).
// Если трек-ключи не заданы — откатываемся на основной токен.
let _fedexTrackToken = null;
let _fedexTrackTokenExp = 0;
async function getFedexTrackToken() {
  if (!FEDEX_TRACK_API_KEY || !FEDEX_TRACK_SECRET_KEY) return getFedexToken(); // фолбэк
  if (_fedexTrackToken && Date.now() < _fedexTrackTokenExp - 60000) return _fedexTrackToken;
  const params = new URLSearchParams();
  params.append('grant_type', 'client_credentials');
  params.append('client_id', FEDEX_TRACK_API_KEY.trim());
  params.append('client_secret', FEDEX_TRACK_SECRET_KEY.trim());
  const r = await fetch(`${FEDEX_BASE}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString()
  });
  const d = await r.json();
  if (!d.access_token) throw new Error('FedEx Track OAuth: ' + JSON.stringify(d).slice(0, 300));
  _fedexTrackToken = d.access_token;
  _fedexTrackTokenExp = Date.now() + (d.expires_in || 3600) * 1000;
  console.log('🚚 FedEx Track OAuth токен получен (отдельный проект)');
  return _fedexTrackToken;
}

// Страны ЕС (таможня не нужна)
const EU_COUNTRIES = new Set(['IT','FR','DE','ES','PT','NL','BE','LU','AT','IE','FI','SE','DK','PL','CZ','SK','SI','HR','HU','RO','BG','GR','CY','MT','EE','LV','LT']);


// Тарифы FedEx: возвращает отсортированный по цене массив доступных сервисов
async function getFedexRates(token, sender, recipientAddr, parcel) {
  try {
    const r = await fetch(`${FEDEX_BASE}/rate/v1/rates/quotes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({
        accountNumber: { value: FEDEX_ACCOUNT },
        requestedShipment: {
          shipper: { address: sender.address },
          recipient: { address: recipientAddr },
          pickupType: 'USE_SCHEDULED_PICKUP',
          packagingType: 'YOUR_PACKAGING',
          rateRequestType: ['ACCOUNT', 'LIST'],
          requestedPackageLineItems: [{
            weight: { units: 'KG', value: parcel.weightKg || 1 },
            dimensions: {
              length: Math.round(parcel.length || 33),
              width: Math.round(parcel.width || 23),
              height: Math.round(parcel.height || 14),
              units: 'CM'
            }
          }]
        }
      })
    });
    const d = await r.json();
    const options = (d.output?.rateReplyDetails || []).map(rd => {
      const shipmentRate = (rd.ratedShipmentDetails || [])[0];
      return {
        serviceType: rd.serviceType,
        serviceName: rd.serviceName || rd.serviceType,
        price: shipmentRate?.totalNetCharge ?? shipmentRate?.totalNetFedExCharge ?? null,
        currency: shipmentRate?.currency || 'EUR'
      };
    }).filter(o => o.serviceType);
    if (!options.length) {
      console.log('🚚 Rates: пусто —', JSON.stringify(d).slice(0, 300));
      return [];
    }
    options.sort((a,b) => (a.price ?? 1e9) - (b.price ?? 1e9));
    console.log('🚚 Rates доступно:', options.map(o => `${o.serviceType}=${o.price}${o.currency}`).join(', '));
    return options;
  } catch(e) {
    console.log('🚚 Rates error:', e.message);
    return [];
  }
}

// ── Создать отправление ──
// ── Код штата/провинции: нормализация + вывод штата США по ZIP ──
// FedEx требует 2-буквенный код штата для США (и ряда стран). Если он пуст или
// задан полным названием — восстанавливаем; для США крайний случай — по индексу.
const US_STATE_BY_NAME = { 'ALABAMA':'AL','ALASKA':'AK','ARIZONA':'AZ','ARKANSAS':'AR','CALIFORNIA':'CA','COLORADO':'CO','CONNECTICUT':'CT','DELAWARE':'DE','DISTRICT OF COLUMBIA':'DC','FLORIDA':'FL','GEORGIA':'GA','HAWAII':'HI','IDAHO':'ID','ILLINOIS':'IL','INDIANA':'IN','IOWA':'IA','KANSAS':'KS','KENTUCKY':'KY','LOUISIANA':'LA','MAINE':'ME','MARYLAND':'MD','MASSACHUSETTS':'MA','MICHIGAN':'MI','MINNESOTA':'MN','MISSISSIPPI':'MS','MISSOURI':'MO','MONTANA':'MT','NEBRASKA':'NE','NEVADA':'NV','NEW HAMPSHIRE':'NH','NEW JERSEY':'NJ','NEW MEXICO':'NM','NEW YORK':'NY','NORTH CAROLINA':'NC','NORTH DAKOTA':'ND','OHIO':'OH','OKLAHOMA':'OK','OREGON':'OR','PENNSYLVANIA':'PA','RHODE ISLAND':'RI','SOUTH CAROLINA':'SC','SOUTH DAKOTA':'SD','TENNESSEE':'TN','TEXAS':'TX','UTAH':'UT','VERMONT':'VT','VIRGINIA':'VA','WASHINGTON':'WA','WEST VIRGINIA':'WV','WISCONSIN':'WI','WYOMING':'WY','PUERTO RICO':'PR' };
const US_ZIP_RANGES = [
  [6,9,'PR'],[10,27,'MA'],[28,29,'RI'],[30,38,'NH'],[39,49,'ME'],[50,59,'VT'],[60,69,'CT'],[70,89,'NJ'],
  [100,149,'NY'],[150,196,'PA'],[197,199,'DE'],[200,205,'DC'],[206,219,'MD'],[220,246,'VA'],[247,268,'WV'],
  [270,289,'NC'],[290,299,'SC'],[300,319,'GA'],[320,349,'FL'],[350,369,'AL'],[370,385,'TN'],[386,397,'MS'],
  [398,399,'GA'],[400,427,'KY'],[430,459,'OH'],[460,479,'IN'],[480,499,'MI'],[500,528,'IA'],[530,549,'WI'],
  [550,567,'MN'],[570,577,'SD'],[580,588,'ND'],[590,599,'MT'],[600,629,'IL'],[630,658,'MO'],[660,679,'KS'],
  [680,693,'NE'],[700,714,'LA'],[716,729,'AR'],[730,749,'OK'],[750,799,'TX'],[800,816,'CO'],[820,831,'WY'],
  [832,838,'ID'],[840,847,'UT'],[850,865,'AZ'],[870,884,'NM'],[885,885,'TX'],[889,898,'NV'],[900,961,'CA'],
  [967,968,'HI'],[970,979,'OR'],[980,994,'WA'],[995,999,'AK']
];
function usStateFromZip(zip) {
  const m = String(zip || '').match(/\d{3,5}/); if (!m) return '';
  const p = parseInt(m[0].slice(0, 3), 10);
  for (const [lo, hi, st] of US_ZIP_RANGES) if (p >= lo && p <= hi) return st;
  return '';
}
function resolveStateCode(country, rawState, zip) {
  let s = String(rawState || '').trim().toUpperCase();
  if (country === 'US') {
    if (s.length > 2) s = US_STATE_BY_NAME[s] || '';       // полное название → код
    if (!/^[A-Z]{2}$/.test(s)) s = usStateFromZip(zip);     // пусто/кривое → по ZIP
    return /^[A-Z]{2}$/.test(s) ? s : undefined;
  }
  s = s.replace(/[^A-Z]/g, '').slice(0, 3);                 // прочие страны: буквы, ≤3
  return s || undefined;
}

app.post('/api/fedex/ship', async (req, res) => {
  try {
    const { orderId, from, recipient, parcel, serviceType, customs } = req.body || {};
    if (!orderId || !recipient || !parcel) return res.status(400).json({ error: 'orderId, recipient, parcel обязательны' });
    const sender = FEDEX_SENDERS[from] || FEDEX_SENDERS.warehouse;

    const orders = loadOrders();
    const order = orders.find(o => o.id === orderId);
    if (!order) return res.status(404).json({ error: 'Заказ не найден' });

    const token = await getFedexToken();

    const rcc = String(recipient.countryCode || 'IT').trim().toUpperCase();
    const isIntl = rcc !== 'IT';
    // FedEx требует таможенную декларацию на международные экспресс-отправления даже внутри ЕС.
    // Прикладываем для любой страны кроме Италии; авто-ретрай ниже добавит её и в остальных случаях.
    const needCustoms = isIntl;
    console.log(`🚚 Ship: страна="${recipient.countryCode}"→"${rcc}", isIntl=${isIntl}, needCustoms=${needCustoms}`);

    const stateCode = resolveStateCode(rcc, recipient.stateCode, recipient.postalCode);
    const recipientAddr = {
      streetLines: [recipient.address1 || '', recipient.address2 || ''].filter(Boolean),
      city: recipient.city || '',
      stateOrProvinceCode: stateCode,
      postalCode: recipient.postalCode || '',
      countryCode: rcc
    };
    console.log(`🚚 Штат получателя: вход="${recipient.stateCode||''}" → итог="${stateCode||'(нет)'}" (${rcc}, zip ${recipient.postalCode||''})`);

    // Тарифы FedEx для этого отправления (для авто-выбора сервиса и/или показа цены)
    const rateOptions = await getFedexRates(token, sender, recipientAddr, parcel);

    // Авто-выбор: самый дешёвый доступный сервис, если сервис не задан явно
    let chosenService = serviceType || null;
    let chosenPrice = null;
    if (!chosenService) {
      const cheapest = rateOptions[0];
      chosenService = cheapest ? cheapest.serviceType : (isIntl ? 'INTERNATIONAL_ECONOMY' : 'FEDEX_REGIONAL_ECONOMY');
      if (cheapest) console.log(`🚚 Выбран дешёвый сервис: ${chosenService}`);
    }
    // Цену показываем ВСЕГДА — берём тариф именно выбранного сервиса; если его нет в ответе — самый дешёвый
    let priceOpt = rateOptions.find(o => o.serviceType === chosenService && o.price != null);
    if (!priceOpt && !serviceType) priceOpt = rateOptions.find(o => o.price != null); // при авто-выборе можно взять дешёвый
    if (priceOpt) chosenPrice = `${priceOpt.price} ${priceOpt.currency}`;

    const requestedShipment = {
      shipper: { contact: sender.contact, address: sender.address },
      recipients: [{
        contact: {
          personName: recipient.personName || 'Recipient',
          phoneNumber: (recipient.phoneNumber || '').replace(/[^\d+]/g, '') || '0000000000'
        },
        address: { ...recipientAddr }
      }],
      serviceType: chosenService,
      packagingType: 'YOUR_PACKAGING',
      pickupType: 'USE_SCHEDULED_PICKUP',
      shippingChargesPayment: {
        paymentType: 'SENDER',
        payor: { responsibleParty: { accountNumber: { value: FEDEX_ACCOUNT } } }
      },
      labelSpecification: {
        imageType: 'PDF',
        labelStockType: 'PAPER_85X11_TOP_HALF_LABEL'
      },
      requestedPackageLineItems: [{
        weight: { units: 'KG', value: parcel.weightKg || 1 },
        dimensions: {
          length: Math.round(parcel.length || 33),
          width: Math.round(parcel.width || 23),
          height: Math.round(parcel.height || 14),
          units: 'CM'
        }
      }]
    };

    const buildCustoms = () => ({
      dutiesPayment: { paymentType: 'RECIPIENT' },
      isDocumentOnly: false,
      commodities: [{
        description: (customs && customs.description) || "Women's leather shoes",
        countryOfManufacture: (customs && customs.countryOfManufacture) || 'IT',
        quantity: (customs && customs.quantity) || 1,
        quantityUnits: 'PCS',
        unitPrice: { amount: (customs && customs.unitPrice) || 100, currency: 'EUR' },
        customsValue: { amount: (customs && customs.totalValue) || 100, currency: 'EUR' },
        weight: { units: 'KG', value: parcel.weightKg || 1 }
      }]
    });

    if (needCustoms || (customs && customs.force)) {
      requestedShipment.customsClearanceDetail = buildCustoms();
    }

    async function doShip() {
      const rr = await fetch(`${FEDEX_BASE}/ship/v1/shipments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({
          labelResponseOptions: 'LABEL',
          accountNumber: { value: FEDEX_ACCOUNT },
          requestedShipment
        })
      });
      return { rr, data: await rr.json() };
    }

    let { rr: shipRes, data: shipData } = await doShip();

    // Если FedEx требует таможню, а мы её не добавили — добавляем и повторяем
    if (!shipRes.ok) {
      const needsCustomsErr = (shipData.errors || []).some(e =>
        String(e.code || '').toUpperCase().includes('CUSTOMSCLEARANCEDETAIL.REQUIRED'));
      if (needsCustomsErr && !requestedShipment.customsClearanceDetail) {
        console.log('🚚 FedEx требует таможню — добавляю декларацию и повторяю');
        requestedShipment.customsClearanceDetail = buildCustoms();
        ({ rr: shipRes, data: shipData } = await doShip());
      }
    }

    if (!shipRes.ok) {
      const errMsg = (shipData.errors || []).map(e => `${e.code}: ${e.message}`).join('; ') || JSON.stringify(shipData).slice(0, 400);
      console.log(`🚚❌ FedEx ship error: ${errMsg}`);
      return res.status(422).json({ error: errMsg });
    }

    const txShipment = shipData.output?.transactionShipments?.[0];
    const piece = txShipment?.pieceResponses?.[0];
    const tracking = piece?.trackingNumber || txShipment?.masterTrackingNumber || null;
    const labelB64 = piece?.packageDocuments?.[0]?.encodedLabel
      || txShipment?.shipmentDocuments?.[0]?.encodedLabel || null;

    if (!tracking) {
      return res.status(422).json({ error: 'FedEx не вернул трек-номер', raw: JSON.stringify(shipData).slice(0, 400) });
    }

    // Сохраняем этикетку PDF на диск
    let labelFile = null;
    if (labelB64) {
      labelFile = `${orderId.replace(/[^\w-]/g,'')}_${tracking}.pdf`;
      fs.writeFileSync(path.join(LABELS_DIR, labelFile), Buffer.from(labelB64, 'base64'));
    }

    // Записываем в заказ
    order.fedex = {
      tracking,
      labelFile,
      from,
      serviceType: requestedShipment.serviceType,
      cost: chosenPrice,                    // стоимость доставки на момент создания этикетки (напр. "12.30 EUR")
      createdAt: new Date().toISOString()
    };

    // Списываем остаток В МОМЕНТ оформления доставки (резерв под отправление),
    // чтобы свободные остатки уменьшались сразу, а не при нажатии «Подобрал, отгрузить».
    // Повторно при фулфилле списания не будет (флаг stockDeducted).
    let deducted = [];
    if (!order.stockDeducted) {
      const inv = loadInventory(), shop = loadShopStock(), showroom = loadShowroom();
      deducted = deductOrderStock(order, inv, shop, showroom);
      order.stockDeducted = true;
      order.stockDeductedAt = new Date().toISOString();
      saveInventory(inv);
      saveShopStockData(shop);
      saveShowroom(showroom);
      bumpInvVersion();
    }
    saveOrders(orders);

    console.log(`🚚 FedEx: отправление создано ${tracking} (${order.shopifyOrderName || orderId})`);

    // ТГ с треком
    await sendTelegram(
      `🚚 <b>FedEx отправление создано</b>\n` +
      `Заказ: <b>${order.shopifyOrderName || orderId}</b>\n` +
      `👤 ${order.customer || ''}\n` +
      `📦 Забор: ${sender.label}\n` +
      `🚛 Сервис: ${requestedShipment.serviceType}${chosenPrice ? ' · ~' + chosenPrice : ''}\n` +
      `🔖 Трек: <code>${tracking}</code>` +
      (deducted.length ? `\n\n📉 <b>Остаток списан (резерв):</b>\n${deducted.join('\n')}` : ''),
      'online'
    );

    res.json({ ok: true, tracking, labelFile, service: requestedShipment.serviceType, price: chosenPrice, deducted });
  } catch (e) {
    console.log('🚚❌ FedEx ship exception:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── Скачать этикетку ──
app.get('/api/fedex/label/:orderId', (req, res) => {
  const orders = loadOrders();
  const order = orders.find(o => o.id === req.params.orderId);
  if (!order || !order.fedex || !order.fedex.labelFile) return res.status(404).send('Label not found');
  const fp = path.join(LABELS_DIR, order.fedex.labelFile);
  if (!fs.existsSync(fp)) return res.status(404).send('Label file missing');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${order.fedex.labelFile}"`);
  fs.createReadStream(fp).pipe(res);
});

// ── Заказать забор ──
app.post('/api/fedex/pickup', async (req, res) => {
  try {
    const { orderId, from, pickupDate, readyTime, closeTime } = req.body || {};
    const sender = FEDEX_SENDERS[from] || FEDEX_SENDERS.warehouse;
    const orders = loadOrders();
    const order = orders.find(o => o.id === orderId);
    if (!order || !order.fedex) return res.status(404).json({ error: 'Заказ или отправление не найдены' });

    const token = await getFedexToken();

    const pickupRes = await fetch(`${FEDEX_BASE}/pickup/v1/pickups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({
        associatedAccountNumber: { value: FEDEX_ACCOUNT },
        originDetail: {
          pickupLocation: {
            contact: sender.contact,
            address: sender.address
          },
          readyDateTimestamp: `${pickupDate}T${readyTime || '14:00'}:00`,
          customerCloseTime: `${closeTime || '18:00'}:00`
        },
        carrierCode: 'FDXE'
      })
    });
    const pd = await pickupRes.json();

    if (!pickupRes.ok) {
      const errMsg = (pd.errors || []).map(e => `${e.code}: ${e.message}`).join('; ') || JSON.stringify(pd).slice(0, 300);
      console.log(`🚚❌ FedEx pickup error: ${errMsg}`);
      return res.status(422).json({ error: errMsg });
    }

    const confirmation = pd.output?.pickupConfirmationCode || pd.output?.confirmationNumber || 'OK';
    order.fedex.pickup = {
      confirmation,
      date: pickupDate,
      window: `${readyTime || '14:00'}–${closeTime || '18:00'}`,
      createdAt: new Date().toISOString()
    };
    saveOrders(orders);

    console.log(`🚚 FedEx pickup подтверждён: ${confirmation} на ${pickupDate}`);

    await sendTelegram(
      `📅 <b>FedEx забор заказан</b>\n` +
      `Заказ: <b>${order.shopifyOrderName || orderId}</b>\n` +
      `📦 Откуда: ${sender.label}\n` +
      `🗓 ${pickupDate}, окно ${readyTime || '14:00'}–${closeTime || '18:00'}\n` +
      `✅ Подтверждение: <code>${confirmation}</code>`,
      'online'
    );

    res.json({ ok: true, confirmation });
  } catch (e) {
    console.log('🚚❌ FedEx pickup exception:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── FedEx Track: статус отправления по трек-номеру ──
async function fedexTrack(tracking) {
  const token = await getFedexTrackToken();
  const r = await fetch(`${FEDEX_BASE}/track/v1/trackingnumbers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}`, 'X-locale': 'en_US' },
    body: JSON.stringify({ includeDetailedScans: true, trackingInfo: [{ trackingNumberInfo: { trackingNumber: String(tracking) } }] })
  });
  let d = {};
  try { d = await r.json(); } catch(e) {}
  // Ошибка уровня API (не авторизован, неверный запрос и т.п.)
  if (!r.ok || (d && d.errors)) {
    const apiError = (d && d.errors) ? d.errors.map(e => `${e.code}: ${e.message}`).join('; ') : `HTTP ${r.status}`;
    console.log(`🚚 track API error [${tracking}]: ${apiError}`);
    return { pickedUp: false, status: null, code: null, apiError, httpStatus: r.status };
  }
  const tr = d?.output?.completeTrackResults?.[0]?.trackResults?.[0];
  if (!tr) {
    console.log(`🚚 track: нет trackResults [${tracking}] — ${JSON.stringify(d).slice(0,300)}`);
    return { pickedUp: false, status: null, code: null, note: 'no trackResults' };
  }
  // Ошибка по конкретному трек-номеру (не найден и т.п.)
  if (tr.error) {
    console.log(`🚚 track: ошибка трека [${tracking}] — ${tr.error.code}: ${tr.error.message}`);
    return { pickedUp: false, status: null, code: null, trackError: `${tr.error.code}: ${tr.error.message}` };
  }
  const latest = tr.latestStatusDetail || {};
  const events = tr.scanEvents || [];
  const code = latest.derivedCode || latest.code || null;
  // «Забран» = пакет уже у FedEx (любой скан после создания этикетки).
  // Коды до забора: OC (Order/Label Created), PL (Plan/Label). Всё остальное — уже в движении.
  const preCodes = ['OC', 'PL', 'SF', 'IN'];
  const movedByCode = code && !preCodes.includes(code);
  const movedByEvent = events.some(e => {
    const et = (e.eventType || '').toUpperCase();
    return ['PU', 'DP', 'AR', 'IT', 'OD', 'DL'].includes(et) || /picked up|in transit|departed|arrived|delivered|out for delivery|received the (package|shipment)|ricevuto il collo/i.test(e.eventDescription || '');
  });
  // «Доставлено»
  const delEvent = events.find(e => (e.eventType || '').toUpperCase() === 'DL' || /delivered|consegnato/i.test(e.eventDescription || ''));
  const delivered = code === 'DL' || !!delEvent || /delivered|consegnato/i.test(latest.statusByLocale || latest.description || '');
  let deliveredAt = null;
  if (delivered) {
    const dt = (tr.dateAndTimes || []).find(x => x.type === 'ACTUAL_DELIVERY');
    deliveredAt = (dt && dt.dateTime) || (delEvent && delEvent.date) || null;
  }
  // Фактический забор (реальное время из трекинга)
  const puEvent = events.find(e => ['PU','PX','DO'].includes((e.eventType || '').toUpperCase()) || /picked up|ricevuto il collo|tendered|shipment tendered/i.test(e.eventDescription || ''));
  let pickedUpAt = null;
  if (movedByCode || movedByEvent) {
    const dt = (tr.dateAndTimes || []).find(x => x.type === 'ACTUAL_PICKUP' || x.type === 'ACTUAL_TENDER');
    pickedUpAt = (dt && dt.dateTime) || (puEvent && puEvent.date) || null;
  }
  return {
    pickedUp: !!(movedByCode || movedByEvent),
    pickedUpAt,
    delivered, deliveredAt,
    status: latest.statusByLocale || latest.description || null,
    code, eventCount: events.length
  };
}

// Ручная проверка статуса по заказу (id, имя заказа или трек-номер)
app.get('/api/fedex/track/:orderId', async (req, res) => {
  try {
    const q = String(req.params.orderId).trim();
    const orders = loadOrders();
    const order = orders.find(o =>
      o.id === q ||
      (o.shopifyOrderName && (o.shopifyOrderName === q || o.shopifyOrderName === '#'+q || o.shopifyOrderName.replace(/^#/,'') === q)) ||
      (o.fedex && String(o.fedex.tracking) === q)
    );
    if (!order || !order.fedex || !order.fedex.tracking) return res.status(404).json({ error: 'Нет трек-номера у заказа' });
    const t = await fedexTrack(order.fedex.tracking);
    res.json({ ok: true, orderId: order.id, orderName: order.shopifyOrderName, fulfilled: !!order.fulfilledAt, tracking: order.fedex.tracking, ...t });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Прямая проверка Track по трек-номеру (диагностика доступа к Track API)
app.get('/api/fedex/track-number/:tracking', async (req, res) => {
  try {
    const t = await fedexTrack(String(req.params.tracking).trim());
    res.json({ ok: true, tracking: req.params.tracking, ...t });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Авто-закрытие заказа по факту забора FedEx ──
const FEDEX_AUTO_FULFILL = (process.env.FEDEX_AUTO_FULFILL || 'on').toLowerCase() !== 'off';
// ── Расписание опроса FedEx ──
// По умолчанию — РАЗ В ДЕНЬ в заданный час (UTC). Италия = UTC+1/+2, т.е. 19 UTC ≈ 20–21 по Милану.
// Можно переключить на частый опрос, задав FEDEX_POLL_MIN (в минутах).
const FEDEX_POLL_MIN = process.env.FEDEX_POLL_MIN ? parseInt(process.env.FEDEX_POLL_MIN, 10) : null;
const FEDEX_POLL_HOUR = process.env.FEDEX_POLL_HOUR != null ? parseInt(process.env.FEDEX_POLL_HOUR, 10) : 19; // час UTC
let _fedexLastPollDay = null;
let _fedexPolling = false;

// Запустить проверку немедленно (для теста)
app.post('/api/fedex/poll-now', async (req, res) => {
  const summary = await pollFedexPickups();
  res.json({ ok: true, ...summary });
});

if (FEDEX_AUTO_FULFILL) {
  console.log(FEDEX_TRACK_API_KEY && FEDEX_TRACK_SECRET_KEY
    ? '🚚 Трекинг: отдельный проект FedEx (Basic Integrated Visibility)'
    : '🚚 Трекинг: основной ключ FedEx (отдельные трек-ключи не заданы)');
  // Прогон вскоре после старта — чтобы после деплоя проверка шла сразу (не дожидаясь суточного окна)
  setTimeout(() => { pollFedexPickups().then(s => { if (s && s.checked) console.log(`🚚 Стартовый прогон: проверено ${s.checked}, закрыто ${(s.closed||[]).length}`); }); }, 8000);
  if (FEDEX_POLL_MIN && FEDEX_POLL_MIN >= 2) {
    setInterval(pollFedexPickups, FEDEX_POLL_MIN * 60 * 1000);
    console.log(`🚚 Авто-закрытие по забору FedEx: ВКЛ · интервал ${FEDEX_POLL_MIN} мин`);
  } else {
    // раз в день: каждые 15 мин сверяем час; когда совпал и сегодня ещё не гоняли — запускаем
    setInterval(() => {
      const now = new Date();
      const dayKey = now.toISOString().slice(0, 10);
      if (now.getUTCHours() === FEDEX_POLL_HOUR && _fedexLastPollDay !== dayKey) {
        _fedexLastPollDay = dayKey;
        pollFedexPickups();
      }
    }, 15 * 60 * 1000);
    console.log(`🚚 Авто-закрытие по забору FedEx: ВКЛ · раз в день в ${FEDEX_POLL_HOUR}:00 UTC`);
  }
} else {
  console.log('🚚 Авто-закрытие по забору FedEx: ВЫКЛ (FEDEX_AUTO_FULFILL=off)');
}

async function pollFedexPickups() {
  const summary = { checked: 0, closed: [], delivered: [], skipped: 'auto-fulfill off or no keys' };
  if (!FEDEX_AUTO_FULFILL || _fedexPolling) return summary;
  const haveTrackKeys = (FEDEX_TRACK_API_KEY && FEDEX_TRACK_SECRET_KEY) || (FEDEX_API_KEY && FEDEX_SECRET_KEY);
  if (!haveTrackKeys) return summary;
  _fedexPolling = true;
  summary.skipped = null;
  try {
    const orders = loadOrders();
    const now = Date.now();
    // есть трек, ещё НЕ доставлен, отправление не старше 30 дней
    // (охватывает и незакрытые — для забора, и закрытые — для отметки о доставке)
    const pending = orders.filter(o =>
      o.fedex && o.fedex.tracking && !o.fedex.delivered &&
      (!o.fedex.createdAt || (now - new Date(o.fedex.createdAt).getTime()) < 30 * 864e5)
    );
    summary.checked = pending.length;
    let ordersChanged = false;
    for (const order of pending) {
      try {
        const t = await fedexTrack(order.fedex.tracking);
        // 1) Забор по трекингу → фиксируем фактическое время отгрузки ВСЕГДА
        //    (даже если заказ уже закрыт — напр. отправления из шоурума закрываются сразу при создании этикетки)
        if (t.pickedUp && !order.fedex.pickedUpAt) {
          order.fedex.pickedUpAt = t.pickedUpAt || new Date().toISOString(); // фактический забор (из трекинга)
          order.fedex.pickupStatus = t.status || t.code || 'picked up';
          order.fedex.pickupDetectedAt = new Date().toISOString();
          ordersChanged = true;
          // Автозакрытие — только для ещё не закрытых заказов
          if (!order.fulfilledAt && !order.fedex.autoFulfillDone) {
            order.fedex.autoFulfillDone = true;
            await fulfillOrderCore(order, orders, {
              reason: `🚚✅ <b>Забран FedEx — автозакрытие</b>\nТрек: <code>${order.fedex.tracking}</code>${order.fedex.pickedUpAt ? `\n📦 Забран: ${new Date(order.fedex.pickedUpAt).toLocaleString('ru-RU',{timeZone:'Europe/Rome'})}` : ''}`
            });
            summary.closed.push(order.shopifyOrderName || order.id);
            console.log(`🚚✅ Авто-fulfill по забору FedEx: ${order.shopifyOrderName || order.id} (${order.fedex.tracking})`);
          } else {
            console.log(`🚚 Забор FedEx зафиксирован (заказ уже закрыт): ${order.shopifyOrderName || order.id} (${order.fedex.tracking}) — ${order.fedex.pickedUpAt}`);
          }
        }
        // 2) Доставлено → отметка с датой
        if (t.delivered && !order.fedex.delivered) {
          order.fedex.delivered = { at: t.deliveredAt || new Date().toISOString(), status: t.status || 'Delivered' };
          ordersChanged = true;
          summary.delivered.push(order.shopifyOrderName || order.id);
          console.log(`🚚📦 Доставлено: ${order.shopifyOrderName || order.id} (${order.fedex.tracking}) — ${order.fedex.delivered.at}`);
          await sendTelegram(`📦✅ <b>Доставлено клиенту</b>\nЗаказ ${order.shopifyOrderName || order.id}\nТрек: <code>${order.fedex.tracking}</code>`, 'online');
        }
      } catch (e) {
        console.log(`🚚 track err ${order.id}: ${e.message}`);
      }
    }
    if (ordersChanged) saveOrders(orders);
  } catch (e) {
    console.log('🚚 poll err: ' + e.message);
    summary.error = e.message;
  } finally {
    _fedexPolling = false;
  }
  return summary;
}

// ════════════════════════════════════════
// СВЕРКА ДОСТАВОК SHOPIFY SHIPPING (BRT / Poste и т.п.)
// Этикетка покупается на сайте (Shopify Shipping). Программа раз в час сверяется с Shopify:
//  • как только по онлайн-заказу появилась этикетка (fulfillment с треком) — «оформляет доставку»
//    (резерв/списание остатка, как у FedEx) и показывает кнопки;
//  • когда BRT реально принял посылку (первый скан, shipment_status in_transit+) — статус «Отгружено»;
//  • при доставке — отметка «Доставлено».
// PDF этикетки Shopify Shipping через API недоступен — печать остаётся в Shopify.
// ════════════════════════════════════════
let _shipSyncing = false;
const SHIP_SHIPPED_STATUSES = ['in_transit', 'out_for_delivery', 'attempted_delivery', 'ready_for_pickup', 'delivered'];

// Точное время передачи перевозчику (первый скан) из событий Shopify-доставки
async function fetchShopifyHandoverTime(shop, token, orderId, fulfillmentId) {
  try {
    const r = await fetch(`https://${shop}/admin/api/2024-04/orders/${orderId}/fulfillments/${fulfillmentId}/events.json`, {
      headers: { 'X-Shopify-Access-Token': token }
    });
    if (!r.ok) return null;
    const d = await r.json();
    const evs = d.fulfillment_events || d.events || [];
    const times = evs
      .filter(e => SHIP_SHIPPED_STATUSES.includes(e.status))
      .map(e => e.happened_at || e.created_at)
      .filter(Boolean)
      .sort();
    return times.length ? times[0] : null;   // самый ранний «движущийся» скан
  } catch (e) { return null; }
}

// Точное время доставки из событий Shopify-доставки
async function fetchShopifyDeliveredTime(shop, token, orderId, fulfillmentId) {
  try {
    const r = await fetch(`https://${shop}/admin/api/2024-04/orders/${orderId}/fulfillments/${fulfillmentId}/events.json`, {
      headers: { 'X-Shopify-Access-Token': token }
    });
    if (!r.ok) return null;
    const d = await r.json();
    const evs = d.fulfillment_events || d.events || [];
    const times = evs
      .filter(e => e.status === 'delivered')
      .map(e => e.happened_at || e.created_at)
      .filter(Boolean)
      .sort();
    return times.length ? times[times.length - 1] : null;  // время события доставки
  } catch (e) { return null; }
}

// Фиксированная стоимость доставки по перевозчику (Shopify не отдаёт цену этикетки через API)
function shipCostFor(carrier) {
  if (/brt|domestic express/i.test(carrier)) return 4.85;
  if (/poste/i.test(carrier)) return 7;
  return null; // FedEx через Shopify / неизвестный — без фикс. цены
}

async function syncShopifyShipments() {
  const summary = [];
  if (_shipSyncing) return { ok: false, busy: true, summary };
  const tokenData = loadShopifyToken();
  if (!tokenData) return { ok: false, error: 'Shopify токен не найден', summary };
  const { shop, token } = tokenData;
  _shipSyncing = true;
  try {
    const orders = loadOrders();
    const now = Date.now();
    // онлайн-заказы Shopify, не через FedEx, не возвращённые, не старше 45 дней.
    // Доставленные пропускаем — КРОМЕ тех, у кого дата доставки ещё не уточнена (exact!==true):
    // их один раз проверяем, чтобы заменить время сверки на фактическое из трекинга.
    const pending = orders.filter(o =>
      o.shopifyId && !o.fedex && !o.returnedAt &&
      !(o.ship && o.ship.delivered && o.ship.delivered.exact) &&
      (!o.createdAt || (now - new Date(o.createdAt).getTime()) < 45 * 864e5)
    );
    let changed = false;
    for (const o of pending) {
      try {
        const r = await fetch(`https://${shop}/admin/api/2024-04/orders/${o.shopifyId}/fulfillments.json`, {
          headers: { 'X-Shopify-Access-Token': token }
        });
        if (r.status === 429) { await new Promise(x => setTimeout(x, 2500)); continue; }
        if (!r.ok) continue;
        const d = await r.json();
        const fs = (d.fulfillments || []).filter(f => f.status !== 'cancelled' && (f.tracking_number || f.tracking_company));
        if (!fs.length) continue;
        const f = fs[fs.length - 1];                       // последняя этикетка
        const tracking = f.tracking_number || null;
        const carrier = f.tracking_company || 'Доставка';
        const trackingUrl = f.tracking_url || (Array.isArray(f.tracking_urls) ? f.tracking_urls[0] : null);
        const ss = f.shipment_status || null;              // null/label_printed/confirmed/in_transit/.../delivered
        let isShipped = SHIP_SHIPPED_STATUSES.includes(ss);
        let isDelivered = ss === 'delivered';

        // FedEx-этикетки, созданные на Shopify: Shopify статус доставки по ним обычно не обновляет —
        // берём реальный статус напрямую из FedEx API по трек-номеру.
        const isFedexCarrier = /fedex/i.test(carrier);
        let fxShippedAt = null, fxDeliveredAt = null;
        if (isFedexCarrier && tracking && (!(o.ship && o.ship.shippedAt) || !(o.ship && o.ship.delivered && o.ship.delivered.exact))) {
          try {
            const t = await fedexTrack(tracking);
            if (t.pickedUp)  { isShipped = true;  fxShippedAt = t.pickedUpAt; }
            if (t.delivered) { isDelivered = true; fxDeliveredAt = t.deliveredAt; }
          } catch (e) { console.log(`📮 fedex track err ${o.id}: ${e.message}`); }
        }

        // 1) Этикетка появилась — «оформляем доставку» (резерв остатка, как у FedEx).
        //    Старые/уже отгруженные заказы подхватываются ТИХО (backfill): без повторного
        //    списания остатка и без ТГ — только фиксируем блок доставки и статусы для вида.
        if (!o.ship) {
          const backfill = (o.status !== 'new') || !!o.fulfilledAt;   // заказ уже закрыт/исторический
          o.ship = { carrier, tracking, trackingUrl, shipmentStatus: ss, labelFrom: 'shopify', cost: shipCostFor(carrier), backfill, arrangedAt: new Date().toISOString() };
          let deducted = [];
          if (!backfill && !o.stockDeducted) {
            const inv = loadInventory(), shopS = loadShopStock(), showroom = loadShowroom();
            try {
              deducted = deductOrderStock(o, inv, shopS, showroom);
              o.stockDeducted = true;
              o.stockDeductedAt = new Date().toISOString();
              saveInventory(inv); saveShopStockData(shopS); saveShowroom(showroom); bumpInvVersion();
            } catch (e) { console.log(`📮 deduct err ${o.id}: ${e.message}`); }
          }
          changed = true;
          summary.push({ order: o.shopifyOrderName || o.id, event: backfill ? 'arranged-backfill' : 'arranged', carrier, tracking });
          console.log(`📮 Доставка оформлена (${carrier})${backfill ? ' [backfill]' : ''} ${o.shopifyOrderName || o.id} — ${tracking}`);
          if (!backfill) {
            await sendTelegram(
              `📮 <b>Доставка оформлена (${carrier})</b>\n` +
              `Заказ: <b>${o.shopifyOrderName || o.id}</b>\n` +
              `👤 ${o.customer || ''}\n` +
              `🔖 Трек: <code>${tracking || '—'}</code>` +
              (deducted.length ? `\n\n📉 <b>Остаток списан (резерв):</b>\n${deducted.join('\n')}` : ''),
              'online'
            );
          }
        } else {
          // обновляем трек/статус, если что-то поменялось
          o.ship.carrier = carrier; o.ship.tracking = tracking; o.ship.trackingUrl = trackingUrl; o.ship.shipmentStatus = ss;
          // бэкфилл стоимости для ранее подтянутых заказов (BRT/Poste)
          if (o.ship.cost == null) { const c = shipCostFor(carrier); if (c != null) o.ship.cost = c; }
          changed = true;
        }

        // 2) Первый скан BRT (отдали в BRT) → «Отгружено» (время — из события Shopify, если есть)
        if ((isShipped || isDelivered) && !o.ship.shippedAt) {
          const handover = isFedexCarrier ? fxShippedAt : await fetchShopifyHandoverTime(shop, token, o.shopifyId, f.id);
          o.ship.shippedAt = handover || new Date().toISOString();
          o.ship.shippedAtExact = !!handover;       // true = реальное время передачи перевозчику, false = время сверки
          if (o.status === 'new') o.status = 'done';
          o.fulfilledAt = o.fulfilledAt || new Date().toISOString();
          changed = true;
          summary.push({ order: o.shopifyOrderName || o.id, event: o.ship.backfill ? 'shipped-backfill' : 'shipped', carrier, tracking });
          console.log(`📮🚚 Отгружено (принято ${carrier})${o.ship.backfill ? ' [backfill]' : ''} ${o.shopifyOrderName || o.id} — ${tracking}`);
          if (!o.ship.backfill) {
            await sendTelegram(
              `🚚 <b>Отгружено — принято ${carrier}</b>\nЗаказ ${o.shopifyOrderName || o.id}\n🔖 <code>${tracking || '—'}</code>`,
              'online'
            );
          }
        }

        // 3) Доставлено клиенту (фактическое время из трекинга; у ранее отмеченных — разово уточняем дату)
        if (isDelivered && !(o.ship.delivered && o.ship.delivered.exact)) {
          const firstTime = !o.ship.delivered;
          const delAt = isFedexCarrier ? fxDeliveredAt : await fetchShopifyDeliveredTime(shop, token, o.shopifyId, f.id);
          o.ship.delivered = {
            at: delAt || (o.ship.delivered && o.ship.delivered.at) || new Date().toISOString(),
            status: 'Delivered',
            exact: !!delAt || !firstTime            // не нашли время при коррекции — больше не перепроверяем
          };
          changed = true;
          if (firstTime) {
            summary.push({ order: o.shopifyOrderName || o.id, event: 'delivered' });
            console.log(`📮📦 Доставлено ${o.shopifyOrderName || o.id} — ${tracking}`);
            if (!o.ship.backfill) {
              await sendTelegram(`📦✅ <b>Доставлено клиенту (${carrier})</b>\nЗаказ ${o.shopifyOrderName || o.id}\n🔖 <code>${tracking || '—'}</code>`, 'online');
            }
          } else {
            console.log(`📮📦 Дата доставки уточнена ${o.shopifyOrderName || o.id} → ${o.ship.delivered.at}`);
          }
        }
      } catch (e) {
        console.log(`📮 sync err ${o.id}: ${e.message}`);
      }
      await new Promise(x => setTimeout(x, 300));         // бережём лимит API
    }

    // ── Сборные отправки: несколько заказов под одной этикеткой (общий трек-номер) ──
    // Перевозчик обновляет статус только на одной этикетке, поэтому «сестринские» заказы
    // с тем же треком висят без передачи. Распространяем статус отгрузки/доставки на всю группу.
    const byTrack = {};
    for (const o of orders) {
      const t = o.ship && o.ship.tracking ? String(o.ship.tracking).trim() : '';
      if (!t || o.returnedAt) continue;
      (byTrack[t] = byTrack[t] || []).push(o);
    }
    for (const t of Object.keys(byTrack)) {
      const grp = byTrack[t];
      if (grp.length < 2) continue;
      const shippedDonor = grp.find(o => o.ship.shippedAt);
      if (shippedDonor) {
        for (const o of grp) {
          if (o.ship.shippedAt) continue;
          o.ship.shippedAt = shippedDonor.ship.shippedAt;
          o.ship.shippedAtExact = shippedDonor.ship.shippedAtExact;
          if (o.ship.shipmentStatus == null) o.ship.shipmentStatus = shippedDonor.ship.shipmentStatus;
          if (o.status === 'new') o.status = 'done';
          o.fulfilledAt = o.fulfilledAt || new Date().toISOString();
          changed = true;
          summary.push({ order: o.shopifyOrderName || o.id, event: 'shipped-sibling', tracking: t });
          console.log(`📮🚚 Отгрузка распространена на ${o.shopifyOrderName || o.id} (общий трек ${t})`);
        }
      }
      const deliveredDonor = grp.find(o => o.ship.delivered);
      if (deliveredDonor) {
        for (const o of grp) {
          if (o.ship.delivered) continue;
          o.ship.delivered = { ...deliveredDonor.ship.delivered };
          changed = true;
          summary.push({ order: o.shopifyOrderName || o.id, event: 'delivered-sibling', tracking: t });
          console.log(`📮📦 Доставка распространена на ${o.shopifyOrderName || o.id} (общий трек ${t})`);
        }
      }
    }

    if (changed) saveOrders(orders);
    return { ok: true, checked: pending.length, summary };
  } catch (e) {
    console.log('📮 sync fatal: ' + e.message);
    return { ok: false, error: e.message, summary };
  } finally {
    _shipSyncing = false;
  }
}

app.post('/api/shopify/sync-shipments', async (req, res) => { res.json(await syncShopifyShipments()); });
app.get('/api/shopify/sync-shipments', async (req, res) => { res.json(await syncShopifyShipments()); });

// старт вскоре после запуска + раз в час
setTimeout(() => { syncShopifyShipments().then(s => { if (s && s.summary && s.summary.length) console.log('📮 Shopify sync (старт):', JSON.stringify(s.summary)); }); }, 12000);
setInterval(() => { syncShopifyShipments(); }, 60 * 60 * 1000);
console.log('📮 Сверка доставок Shopify Shipping (BRT/Poste): ВКЛ · раз в час');

// ════════════════════════════════════════
// API: Точечные складские операции (атомарно на сервере)
// ops: [{ op: 'deduct_shop'|'add_shop'|'deduct_wh'|'add_wh',
//         barcode?, name?, color?, material?, size?, qty, location? }]
// Выполняются на серверных данных — без гонок между устройствами.
// ════════════════════════════════════════

// Уплотнение ячеек-коробок: пустая коробка изымается, стопка выше опускается на уровень ниже
// Формат ячейки: К<колонна>-М<уровень>. Другие форматы не трогаем.
function compactWarehouseCells(inv) {
  const re = /^К(\d+)-М(\d+)$/i;
  const cols = {}; // колонна → уровень → totalQty
  inv.forEach(i => {
    const m = re.exec(String(i.location || '').trim());
    if (!m) return;
    const col = m[1], lvl = parseInt(m[2]);
    if (!cols[col]) cols[col] = {};
    cols[col][lvl] = (cols[col][lvl] || 0) + (i.qty || 0);
  });

  const renames = [];
  for (const col of Object.keys(cols)) {
    const levels = Object.keys(cols[col]).map(Number).sort((a,b) => a-b);
    const nonEmpty = levels.filter(l => cols[col][l] > 0);
    // Новая нумерация: непустые уровни получают 1..N по порядку
    const mapping = {};
    nonEmpty.forEach((oldLvl, idx) => { mapping[oldLvl] = idx + 1; });

    levels.forEach(oldLvl => {
      const oldLoc = `К${col}-М${oldLvl}`;
      if (cols[col][oldLvl] === 0) {
        // Пустая коробка исчезает: удаляем её нулевые записи
        for (let k = inv.length - 1; k >= 0; k--) {
          if (String(inv[k].location || '').trim().toLowerCase() === oldLoc.toLowerCase()) inv.splice(k, 1);
        }
      } else if (mapping[oldLvl] !== oldLvl) {
        const newLoc = `К${col}-М${mapping[oldLvl]}`;
        inv.forEach(i => {
          if (String(i.location || '').trim().toLowerCase() === oldLoc.toLowerCase()) i.location = newLoc;
        });
        renames.push(`${oldLoc}→${newLoc}`);
      }
      // Убираем нулевые записи внутри непустого уровня (чтобы не мусорили на карте)
      for (let k = inv.length - 1; k >= 0; k--) {
        const loc = String(inv[k].location || '').trim();
        if ((inv[k].qty || 0) <= 0 && re.test(loc) && loc.split('-')[0] === `К${col}`) {
          inv.splice(k, 1);
        }
      }
    });
  }
  if (renames.length) console.log(`📦 Ячейки уплотнены: ${renames.join(', ')}`);
  return renames;
}

app.post('/api/stock/ops', (req, res) => {
  const { ops } = req.body || {};
  if (!Array.isArray(ops) || !ops.length) return res.status(400).json({ error: 'Expected ops array' });

  const inv = loadInventory();
  const shop = loadShopStock();
  const showroom = loadShowroom();
  const results = [];

  const norm = s => String(s||'').trim().toLowerCase();
  const matchByKey = (i, o) =>
    (i.name||'') === (o.name||'') &&
    String(i.size) === String(o.size) &&
    (!o.color || (i.color||'') === o.color) &&
    (!o.material || (i.material||'') === o.material);
  // Мягкое совпадение: без учёта регистра и материала (для расхождений в данных)
  const matchLoose = (i, o) =>
    norm(i.name) === norm(o.name) &&
    String(i.size) === String(o.size) &&
    norm(i.color) === norm(o.color);

  for (const o of ops) {
    const qty = o.op === 'set_sr' ? Math.max(0, parseInt(o.qty) || 0) : Math.max(1, parseInt(o.qty) || 1);
    const bc = o.barcode ? String(o.barcode).trim() : null;
    let r = { op: o.op, barcode: bc, qty, ok: false };

    if (o.op === 'deduct_shop' || o.op === 'add_shop') {
      let candidates = bc ? shop.filter(i => String(i.barcode||'').trim() === bc) : [];
      if (!candidates.length) candidates = shop.filter(i => matchByKey(i, o));
      if (o.op === 'deduct_shop') {
        candidates = candidates.filter(i => (i.shopQty||0) > 0);
        let remaining = qty;
        candidates.forEach(i => {
          if (remaining <= 0) return;
          const take = Math.min(i.shopQty, remaining);
          i.shopQty -= take; remaining -= take;
        });
        r.ok = remaining === 0;
        r.deducted = qty - remaining;
        if (remaining > 0) r.error = 'insufficient_shop_stock';
      } else {
        if (candidates.length) {
          candidates[0].shopQty = (candidates[0].shopQty||0) + qty;
        } else {
          shop.push({ name: o.name||'?', material: o.material||null, color: o.color||'',
                      size: o.size, shopQty: qty, barcode: bc });
        }
        r.ok = true;
      }
    } else if (o.op === 'deduct_wh' || o.op === 'add_wh') {
      let candidates = [];
      if (o.op === 'add_wh' && o.location) {
        // Приход в КОНКРЕТНУЮ ячейку: ищем запись только в ней (по ШК, затем по ключу)
        candidates = bc ? inv.filter(i => String(i.barcode||'').trim() === bc && i.location === o.location) : [];
        if (!candidates.length) candidates = inv.filter(i => matchByKey(i, o) && i.location === o.location);
      } else if (o.location) {
        // Списание СТРОГО из указанной ячейки (по ШК, затем по точному ключу). Без «мягких» совпадений.
        candidates = bc ? inv.filter(i => String(i.barcode||'').trim() === bc && i.location === o.location) : [];
        if (!candidates.length) candidates = inv.filter(i => matchByKey(i, o) && i.location === o.location);
      } else {
        // Ячейка не задана: по ШК (в любой ячейке), затем по точному ключу
        if (bc) candidates = inv.filter(i => String(i.barcode||'').trim() === bc);
        if (!candidates.length) candidates = inv.filter(i => matchByKey(i, o));
      }
      if (o.op === 'deduct_wh') {
        candidates = candidates.filter(i => i.qty > 0);
        let remaining = qty;
        const cells = [];
        candidates.forEach(i => {
          if (remaining <= 0) return;
          const take = Math.min(i.qty, remaining);
          i.qty -= take; remaining -= take;
          cells.push(`${i.location}×${take}`);
        });
        r.ok = remaining === 0;
        r.deducted = qty - remaining;
        r.cells = cells;
        if (remaining > 0) r.error = 'insufficient_wh_stock';
      } else {
        if (candidates.length) {
          candidates[0].qty = (candidates[0].qty||0) + qty;
          r.cell = candidates[0].location;
        } else {
          inv.push({ id: Date.now() + Math.random(), name: o.name||'?', brand: 'Alagio',
                     sku: 'OP', size: o.size, color: o.color||'', material: o.material||'',
                     qty, location: o.location || 'ВОЗВРАТ', barcode: bc || undefined,
                     addedAt: new Date().toLocaleDateString('ru-RU') });
          r.cell = o.location || 'ВОЗВРАТ';
        }
        r.ok = true;
      }
    } else if (o.op === 'deduct_sr' || o.op === 'add_sr' || o.op === 'set_sr') {
      let candidates = bc ? showroom.filter(i => String(i.barcode||'').trim() === bc) : [];
      if (!candidates.length) candidates = showroom.filter(i => matchByKey(i, o));
      if (!candidates.length && o.op === 'deduct_sr') {
        candidates = showroom.filter(i => matchLoose(i, o) && (i.qty||0) > 0);
        if (candidates.length) console.log(`🏛️ deduct_sr мягкое совпадение: ${o.name} ${o.color} EU${o.size} (ШК заказа=${bc||'нет'})`);
      }
      if (o.op === 'deduct_sr') {
        candidates = candidates.filter(i => (i.qty||0) > 0);
        let remaining = qty;
        candidates.forEach(i => {
          if (remaining <= 0) return;
          const take = Math.min(i.qty, remaining);
          i.qty -= take; remaining -= take;
        });
        r.ok = remaining === 0;
        r.deducted = qty - remaining;
        if (remaining > 0) {
          r.error = 'insufficient_showroom_stock';
          console.log(`🏛️❌ deduct_sr НЕ списано: ${o.name} ${o.color} EU${o.size} qty=${qty} ШК=${bc||'нет'} — кандидатов ${candidates.length}`);
        }
      } else if (o.op === 'add_sr') {
        if (candidates.length) {
          candidates[0].qty = (candidates[0].qty||0) + qty;
        } else {
          showroom.push({ name: o.name||'?', material: o.material||null, color: o.color||'',
                          size: o.size, qty, barcode: bc });
        }
        r.ok = true;
      } else { // set_sr — инвентаризация: установить точное значение
        const setQty = Math.max(0, parseInt(o.qty) || 0);
        if (candidates.length) {
          candidates[0].qty = setQty;
        } else {
          showroom.push({ name: o.name||'?', material: o.material||null, color: o.color||'',
                          size: o.size, qty: setQty, barcode: bc });
        }
        r.ok = true;
      }
    } else {
      r.error = 'unknown_op';
    }
    results.push(r);
  }

  // Уплотняем коробки-ячейки, если были складские списания
  let cellRenames = [];
  if (ops.some(o => o.op === 'deduct_wh')) {
    cellRenames = compactWarehouseCells(inv);
  }

  saveInventory(inv);
  saveShopStockData(shop);
  saveShowroom(showroom);
  const v = bumpInvVersion();
  console.log(`🎯 stock/ops: ${results.filter(r=>r.ok).length}/${results.length} ок (v${v})`);
  res.json({ ok: true, results, version: v, inventory: inv, shopStock: shop, showroom, cellRenames });
});



// Переезд ячейки: все товары из fromLoc получают newLoc (объединяется, если newLoc уже занята)
// Нормализация ячейки: латинские K/M → кириллические К/М, uppercase, trim.
// Локации склада всегда в формате К#-М# (кириллица) — латиница это всегда опечатка ввода.
function normCell(s) {
  return String(s == null ? '' : s).trim().toUpperCase()
    .replace(/K/g, 'К')   // Latin K (U+004B) → Cyrillic К (U+041A)
    .replace(/M/g, 'М');  // Latin M (U+004D) → Cyrillic М (U+041C)
}

app.post('/api/warehouse/move-cell', (req, res) => {
  const { from, to } = req.body || {};
  if (!from || !to) return res.status(400).json({ error: 'from и to обязательны' });
  const fromN = normCell(from), toN = normCell(to);
  if (fromN === toN) return res.status(400).json({ error: 'Совпадают' });

  const inv = loadInventory();

  // Самолечение: приводим ВСЕ локации к каноничному виду (латиница K/M → кириллица),
  // чтобы ранее записанные «латинские» ячейки чинились и корректно рисовались на карте.
  let normalizedCount = 0;
  inv.forEach(i => {
    const canon = normCell(i.location);
    if (i.location != null && canon !== String(i.location)) { i.location = canon; normalizedCount++; }
  });

  let moved = 0;
  inv.forEach(i => {
    if (normCell(i.location) === fromN) { i.location = toN; moved++; }
  });
  if (!moved) return res.status(404).json({ error: 'В ячейке нет товаров' });

  saveInventory(inv);
  const v = bumpInvVersion();
  console.log(`📦 Переезд ячейки: ${fromN} → ${toN} (${moved} позиций; нормализовано ${normalizedCount}, v${v})`);
  res.json({ ok: true, moved, from: fromN, to: toN, normalized: normalizedCount, version: v, inventory: inv });
});

// Ручное уплотнение всех коробок-ячеек склада
app.post('/api/warehouse/compact', (req, res) => {
  const inv = loadInventory();
  const renames = compactWarehouseCells(inv);
  saveInventory(inv);
  const v = bumpInvVersion();
  console.log(`📦 Ручное уплотнение: ${renames.length} переездов (v${v})`);
  res.json({ ok: true, renames, version: v, inventory: inv });
});

app.post('/api/telegram', async (req, res) => {
  const { text, topic } = req.body;
  if (!text) return res.status(400).json({ error: 'No text' });
  const finalTopic = topic || guessTopicFromText(text);
  if (!topic && finalTopic) console.log(`📬 Тема не передана клиентом — определена по тексту: ${finalTopic}`);
  const r = await sendTelegram(text, finalTopic);
  if (!r.ok) return res.status(502).json({ error: 'Telegram: ' + r.error });
  res.json({ ok: true });
});

// ════════════════════════════════════════
// API: Штрихкоды
// ════════════════════════════════════════
const BARCODES_FILE = path.join(DATA_DIR, 'barcodes.json');
function loadBarcodes() {
  try { return JSON.parse(fs.readFileSync(BARCODES_FILE, 'utf8')); } catch { return {}; }
}
function saveBarcodes(data) {
  fs.writeFileSync(BARCODES_FILE, JSON.stringify(data, null, 2));
}

app.get('/api/barcodes', (req, res) => {
  res.json(loadBarcodes());
});

app.post('/api/barcodes', (req, res) => {
  const data = req.body;
  if (typeof data !== 'object') return res.status(400).json({ error: 'Expected object' });
  saveBarcodes(data);
  res.json({ ok: true });
});

// ════════════════════════════════════════
// API: Перемещения
// ════════════════════════════════════════
const TRANSFERS_FILE = path.join(DATA_DIR, 'transfers.json');
function loadTransfersData() {
  try { return JSON.parse(fs.readFileSync(TRANSFERS_FILE, 'utf8')); }
  catch { return { transferOrders: [], transitItems: [] }; }
}
function saveTransfersData(data) {
  fs.writeFileSync(TRANSFERS_FILE, JSON.stringify(data, null, 2));
}

// Ранг статуса перемещения: сборка(0) → в пути(1) → принят/отменён(3).
// Статус только продвигается вперёд, поэтому при слиянии двух устройств
// побеждает более «продвинутый» статус — устаревшая копия «в пути» не может
// откатить уже принятый заказ.
const _TRF_RANK = { assembling: 0, in_transit: 1, done: 3, cancelled: 3 };
const _trfRank = s => (_TRF_RANK[s] != null ? _TRF_RANK[s] : 0);
const _trfClosed = s => s === 'done' || s === 'cancelled';

// Приводит данные перемещений в согласованное состояние:
//  • если позиция есть в «товаре в пути» (активная), но соответствующего заказа
//    нет в списке заказов — восстанавливаем заказ из данных transit, чтобы по нему
//    появилась карточка с кнопкой «Собран/Принять» (иначе им нельзя управлять);
//  • убираем из «товара в пути» всё, что относится к принятым/отменённым заказам.
// Возвращает { data, changed }.
function reconcileTransfersData(raw) {
  const orders = Array.isArray(raw && raw.transferOrders) ? raw.transferOrders.slice() : [];
  const transit = Array.isArray(raw && raw.transitItems) ? raw.transitItems.slice() : [];
  const haveOrder = new Set(orders.map(o => o && o.id).filter(v => v != null));
  let changed = false;

  transit.forEach(t => {
    if (!t || t.orderId == null) return;
    if (haveOrder.has(t.orderId)) return;
    if (_trfClosed(t.status)) return; // закрытые всё равно уберём ниже
    // Восстанавливаем минимально достаточный заказ из записи «в пути»
    const num = String(t.orderId).replace(/^TRF-/, '');
    const st = (t.status === 'in_transit') ? 'in_transit' : 'assembling';
    orders.unshift({
      id: t.orderId, num,
      from: t.from, to: t.to,
      fromLabel: t.fromLabel, toLabel: t.toLabel,
      date: t.date,
      items: Array.isArray(t.items) ? t.items : [],
      status: st,
      createdAt: t.createdAt || new Date().toISOString(),
      sentAt: st === 'in_transit' ? (t.sentAt || new Date().toISOString()) : null,
      arrivedAt: null,
      plannedArrival: t.plannedArrival || null,
      isSupply: !!t.isSupply,
      _recovered: true
    });
    haveOrder.add(t.orderId);
    changed = true;
  });

  // Убираем «в пути» для принятых/отменённых заказов
  const statusById = new Map(orders.map(o => [o.id, o.status]));
  const cleanTransit = transit.filter(t => !_trfClosed(statusById.get(t.orderId)));
  if (cleanTransit.length !== transit.length) changed = true;

  return { data: { transferOrders: orders, transitItems: cleanTransit }, changed };
}

app.get('/api/transfers', (req, res) => {
  const { data, changed } = reconcileTransfersData(loadTransfersData());
  if (changed) saveTransfersData(data);
  res.json(data);
});

app.post('/api/transfers', (req, res) => {
  const { transferOrders, transitItems } = req.body;
  if (!transferOrders || !transitItems) return res.status(400).json({ error: 'Invalid data' });

  const current = loadTransfersData();

  // ── Слияние заказов по id (а не полная перезапись) ──
  const orderMap = new Map();
  (current.transferOrders || []).forEach(o => { if (o && o.id != null) orderMap.set(o.id, o); });
  (transferOrders || []).forEach(o => {
    if (!o || o.id == null) return;
    const prev = orderMap.get(o.id);
    // Нет прежнего — берём новый. Иначе: более продвинутый статус побеждает,
    // при равном ранге — входящий (последняя запись).
    orderMap.set(o.id, (!prev || _trfRank(o.status) >= _trfRank(prev.status)) ? o : prev);
  });
  const mergedOrders = Array.from(orderMap.values());

  // ── Слияние «товара в пути» по orderId ──
  const transitMap = new Map();
  (current.transitItems || []).forEach(t => { if (t && t.orderId != null) transitMap.set(t.orderId, t); });
  (transitItems || []).forEach(t => { if (t && t.orderId != null) transitMap.set(t.orderId, t); });
  const mergedTransit = Array.from(transitMap.values());

  // Восстанавливаем недостающие заказы и чистим «в пути» у закрытых
  const { data } = reconcileTransfersData({ transferOrders: mergedOrders, transitItems: mergedTransit });

  saveTransfersData(data);
  res.json({ ok: true, transferOrders: data.transferOrders, transitItems: data.transitItems });
});

// ════════════════════════════════════════
// API: Остатки по qty (только количество)
// ════════════════════════════════════════
const QTY_FILE = path.join(DATA_DIR, 'qty.json');
function loadQty() {
  try { return JSON.parse(fs.readFileSync(QTY_FILE, 'utf8')); } catch { return {}; }
}
function saveQty(data) {
  fs.writeFileSync(QTY_FILE, JSON.stringify(data, null, 2));
}

app.get('/api/qty', (req, res) => {
  res.json(loadQty());
});

app.post('/api/qty', (req, res) => {
  const data = req.body;
  if (typeof data !== 'object' || Array.isArray(data)) return res.status(400).json({ error: 'Expected object' });
  const current = loadQty();
  Object.assign(current, data);
  saveQty(current);
  res.json({ ok: true });
});

// ════════════════════════════════════════
// ФОТО МОДЕЛЕЙ
// ════════════════════════════════════════
const PHOTOS_DIR = path.join(DATA_DIR, 'photos');
if (!fs.existsSync(PHOTOS_DIR)) fs.mkdirSync(PHOTOS_DIR, { recursive: true });
if (!fs.existsSync(PHOTOS_DIR)) fs.mkdirSync(PHOTOS_DIR);

// Отдаём фото
app.use('/photos', express.static(PHOTOS_DIR));

// Загрузка фото (multipart/form-data)
app.post('/api/photos/:model', (req, res) => {
  const model = req.params.model.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  const chunks = [];
  let contentType = 'image/jpeg';

  req.on('data', chunk => chunks.push(chunk));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    // Определяем расширение по Content-Type заголовку
    const ct = req.headers['content-type'] || '';
    const ext = ct.includes('png') ? 'png' : ct.includes('webp') ? 'webp' : 'jpg';
    const filename = `${model}.${ext}`;
    const filepath = path.join(PHOTOS_DIR, filename);

    // Удаляем старые версии этой модели
    ['jpg','jpeg','png','webp'].forEach(e => {
      const old = path.join(PHOTOS_DIR, `${model}.${e}`);
      if (fs.existsSync(old)) fs.unlinkSync(old);
    });

    fs.writeFileSync(filepath, body);
    console.log(`📸 Фото загружено: ${filename}`);
    res.json({ ok: true, url: `/photos/${filename}` });
  });
});

// Список загруженных фото
app.get('/api/photos', (req, res) => {
  try {
    const files = fs.readdirSync(PHOTOS_DIR)
      .filter(f => /\.(jpg|jpeg|png|webp)$/i.test(f))
      .map(f => ({ model: f.replace(/\.[^.]+$/, ''), url: `/photos/${f}` }));
    res.json(files);
  } catch { res.json([]); }
});

// Удалить фото модели
app.delete('/api/photos/:model', (req, res) => {
  const model = req.params.model.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  let deleted = false;
  ['jpg','jpeg','png','webp'].forEach(e => {
    const f = path.join(PHOTOS_DIR, `${model}.${e}`);
    if (fs.existsSync(f)) { fs.unlinkSync(f); deleted = true; }
  });
  res.json({ ok: deleted });
});

app.listen(PORT, () => {
  console.log(`🚀 AlagioStore сервер запущен на порту ${PORT}`);
});
