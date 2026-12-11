const express = require('express');
const cors = require('cors');
const axios = require('axios');

const app = express();

const dominiosPermitidos = [
  'https://presuya.com.ar',
  'https://www.presuya.com.ar',
  'http://localhost',
  'http://127.0.0.1'
];

app.use(cors({
    origin: function (origin, callback) {
        if (!origin || dominiosPermitidos.some(domain => origin.startsWith(domain))) {
            callback(null, true);
        } else {
            callback(new Error('Bloqueado por política de seguridad CORS'));
        }
    },
    allowedHeaders: ['Content-Type', 'x-odoo-password']
}));

app.use(express.json());

const { ODOO_URL, ODOO_DB, ODOO_USER } = process.env; 

// 1. ENDPOINT GENERAL: LISTA DE PRODUCTOS
app.get('/api/productos', async (req, res) => {
  try {
    const ODOO_API_KEY = req.headers['x-odoo-password'];
    if (!ODOO_API_KEY) return res.status(401).json({ error: "Acceso denegado." });

    const authPayload = { jsonrpc: "2.0", method: "call", params: { db: ODOO_DB, login: ODOO_USER, password: ODOO_API_KEY } };
    const authRes = await axios.post(`${ODOO_URL}/web/session/authenticate`, authPayload);
    
    let sessionId = null;
    const cookies = authRes.headers['set-cookie'];
    if (cookies) {
        const sessionCookie = cookies.find(c => c.startsWith('session_id='));
        if (sessionCookie) sessionId = sessionCookie.split(';')[0].split('=')[1];
    }
    if (!sessionId && authRes.data.result && authRes.data.result.session_id) sessionId = authRes.data.result.session_id;

    const productPayload = { 
      jsonrpc: "2.0", method: "call", 
      params: { 
        model: "product.product", method: "search_read", 
        args: [[["sale_ok", "=", true]]], 
        kwargs: { fields: ["display_name", "default_code", "lst_price", "image_256", "uom_id", "categ_id", "product_tmpl_id", "product_template_variant_value_ids", "x_studio_ico"] } 
      } 
    };

    const templatePayload = { jsonrpc: "2.0", method: "call", params: { model: "product.template", method: "search_read", args: [[]], kwargs: { fields: ["id", "name", "product_tag_ids"] } } };
    const tagPayload = { jsonrpc: "2.0", method: "call", params: { model: "product.tag", method: "search_read", args: [[]], kwargs: { fields: ["id", "name"] } } };
    const quantPayload = { jsonrpc: "2.0", method: "call", params: { model: "stock.quant", method: "search_read", args: [[["location_id.usage", "=", "internal"]]], kwargs: { fields: ["product_id", "location_id", "quantity"] } } };
    const extIdPayload = { jsonrpc: "2.0", method: "call", params: { model: "ir.model.data", method: "search_read", args: [[["model", "=", "product.product"]]], kwargs: { fields: ["res_id", "module", "name", "complete_name"] } } };
    const variantValuesPayload = { jsonrpc: "2.0", method: "call", params: { model: "product.template.attribute.value", method: "search_read", args: [[]], kwargs: { fields: ["id", "display_name", "attribute_id", "name"] } } };

    const [prodRes, tempRes, tagRes, quantRes, extIdRes, varValRes] = await Promise.all([
        axios.post(`${ODOO_URL}/web/dataset/call_kw`, productPayload, { headers: { 'Cookie': `session_id=${sessionId}` } }),
        axios.post(`${ODOO_URL}/web/dataset/call_kw`, templatePayload, { headers: { 'Cookie': `session_id=${sessionId}` } }),
        axios.post(`${ODOO_URL}/web/dataset/call_kw`, tagPayload, { headers: { 'Cookie': `session_id=${sessionId}` } }),
        axios.post(`${ODOO_URL}/web/dataset/call_kw`, quantPayload, { headers: { 'Cookie': `session_id=${sessionId}` } }),
        axios.post(`${ODOO_URL}/web/dataset/call_kw`, extIdPayload, { headers: { 'Cookie': `session_id=${sessionId}` } }),
        axios.post(`${ODOO_URL}/web/dataset/call_kw`, variantValuesPayload, { headers: { 'Cookie': `session_id=${sessionId}` } })
    ]);

    const productos = prodRes.data.result || [];
    const templates = tempRes.data.result || [];
    const tagsRaw = tagRes.data.result || [];
    const quants = quantRes.data.result || [];
    const extIds = extIdRes.data.result || [];
    const varValuesRaw = varValRes.data.result || [];

    const tagsMap = {}; tagsRaw.forEach(t => { tagsMap[t.id] = t.name; });
    const templateTagsMap = {}; const templateNamesMap = {};
    templates.forEach(t => {
        templateNamesMap[t.id] = t.name;
        if (t.product_tag_ids && Array.isArray(t.product_tag_ids)) templateTagsMap[t.id] = t.product_tag_ids.map(id => tagsMap[id]).filter(Boolean).join(', ');
    });

    const attrValuesMap = {};
    varValuesRaw.forEach(v => { attrValuesMap[v.id] = { id: v.id, display_name: v.display_name, name: v.name, attribute_name: v.attribute_id ? v.attribute_id[1] : "" }; });

    const extIdMap = {};
    extIds.forEach(ext => {
        const idCompleto = ext.complete_name || (ext.module && ext.name ? `${ext.module}.${ext.name}` : null);
        if (idCompleto) extIdMap[ext.res_id] = idCompleto;
    });

    const catalogo = productos.map(p => {
        const stockProduct = quants.filter(q => q.product_id && q.product_id[0] === p.id);
        let total = 0;
        stockProduct.forEach(q => { if (q.quantity > 0) total += q.quantity; });

        let nombreCategoria = "General";
        if (p.categ_id && Array.isArray(p.categ_id)) nombreCategoria = p.categ_id[1];

        const tmplId = p.product_tmpl_id ? p.product_tmpl_id[0] : null;
        const nombreMatriz = tmplId && templateNamesMap[tmplId] ? templateNamesMap[tmplId] : p.display_name;

        return {
            id: p.id,
            tmpl_id: tmplId,
            nombre_matriz: nombreMatriz,
            id_externo: extIdMap[p.id] || `__export__.product_product_${p.id}`,
            sku: p.default_code,
            nombre: p.display_name,
            precio: p.lst_price,
            foto: p.image_256,
            categ_id: nombreCategoria,
            total: total
        };
    });

    res.json(catalogo);
  } catch (error) {
    res.status(500).json({ error: "Error interno" });
  }
});

// 2. ENDPOINT: RESUMEN DE MOVIMIENTOS GLOBALES
app.post('/api/movimientos-resumen', async (req, res) => {
  try {
    const ODOO_API_KEY = req.headers['x-odoo-password'];
    const { fecha_desde, fecha_hasta } = req.body;

    if (!ODOO_API_KEY) return res.status(401).json({ error: "No autorizado" });

    const authPayload = { jsonrpc: "2.0", method: "call", params: { db: ODOO_DB, login: ODOO_USER, password: ODOO_API_KEY } };
    const authRes = await axios.post(`${ODOO_URL}/web/session/authenticate`, authPayload);
    let sessionId = null;
    if (authRes.headers['set-cookie']) sessionId = authRes.headers['set-cookie'].find(c => c.startsWith('session_id=')).split(';')[0].split('=')[1];

    const locPayload = { jsonrpc: "2.0", method: "call", params: { model: "stock.location", method: "search_read", args: [[]], kwargs: { fields: ["id", "usage"] } } };
    const locRes = await axios.post(`${ODOO_URL}/web/dataset/call_kw`, locPayload, { headers: { 'Cookie': `session_id=${sessionId}` } });
    const locMap = {};
    (locRes.data.result || []).forEach(l => locMap[l.id] = l.usage);

    let domain = [["state", "=", "done"]];
    if (fecha_desde) domain.push(["date", ">=", `${fecha_desde} 00:00:00`]);
    if (fecha_hasta) domain.push(["date", "<=", `${fecha_hasta} 23:59:59`]);

    const movePayload = {
      jsonrpc: "2.0", method: "call",
      params: { 
        model: "stock.move.line", method: "search_read", 
        args: [domain],
        kwargs: { fields: ["product_id", "location_id", "location_dest_id", "qty_done"] } 
      }
    };
    const moveRes = await axios.post(`${ODOO_URL}/web/dataset/call_kw`, movePayload, { headers: { 'Cookie': `session_id=${sessionId}` } });
    const movs = moveRes.data.result || [];

    const resumen = {};
    movs.forEach(m => {
        if (!m.product_id) return;
        const pid = m.product_id[0];
        if (!resumen[pid]) resumen[pid] = { entradas: 0, salidas: 0 };

        const uOrig = locMap[m.location_id[0]];
        const uDest = locMap[m.location_dest_id[0]];

        if (uOrig !== 'internal' && uDest === 'internal') resumen[pid].entradas += m.qty_done;
        if (uOrig === 'internal' && uDest !== 'internal') resumen[pid].salidas += m.qty_done;
    });

    res.json(resumen);
  } catch (error) {
    res.status(500).json({ error: "Error interno" });
  }
});

// 3. ENDPOINT: FOTO HD
app.get('/api/producto-foto-hd/:id', async (req, res) => {
  try {
    const ODOO_API_KEY = req.headers['x-odoo-password'];
    const prodId = parseInt(req.params.id);
    if (!ODOO_API_KEY || isNaN(prodId)) return res.status(400).json({ error: "Parámetros inválidos" });

    const authPayload = { jsonrpc: "2.0", method: "call", params: { db: ODOO_DB, login: ODOO_USER, password: ODOO_API_KEY } };
    const authRes = await axios.post(`${ODOO_URL}/web/session/authenticate`, authPayload);
    let sessionId = null;
    if (authRes.headers['set-cookie']) sessionId = authRes.headers['set-cookie'].find(c => c.startsWith('session_id=')).split(';')[0].split('=')[1];

    const hdPayload = { jsonrpc: "2.0", method: "call", params: { model: "product.product", method: "read", args: [[prodId], ["image_1920"]] } };
    const hdRes = await axios.post(`${ODOO_URL}/web/dataset/call_kw`, hdPayload, { headers: { 'Cookie': `session_id=${sessionId}` } });
    const result = hdRes.data.result;
    if (result && result.length > 0 && result[0].image_1920) return res.json({ foto_hd: result[0].image_1920 });

    res.status(404).json({ error: "No se encontró imagen HD" });
  } catch (error) { res.status(500).json({ error: "Error obteniendo HD" }); }
});

// 4. ENDPOINT: HISTORIAL 360 DEL PRODUCTO (Lee ICO explícitamente)
app.get('/api/producto-historial/:id', async (req, res) => {
  try {
    const ODOO_API_KEY = req.headers['x-odoo-password'];
    const prodId = parseInt(req.params.id);

    if (!ODOO_API_KEY || isNaN(prodId)) return res.status(400).json({ error: "Parámetros inválidos" });

    const authPayload = { jsonrpc: "2.0", method: "call", params: { db: ODOO_DB, login: ODOO_USER, password: ODOO_API_KEY } };
    const authRes = await axios.post(`${ODOO_URL}/web/session/authenticate`, authPayload);
    let sessionId = null;
    if (authRes.headers['set-cookie']) sessionId = authRes.headers['set-cookie'].find(c => c.startsWith('session_id=')).split(';')[0].split('=')[1];

    const infoPayload = { jsonrpc: "2.0", method: "call", params: { model: "product.product", method: "read", args: [[prodId], ["display_name", "default_code", "image_256", "lst_price"]] } };
    const salesPayload = { jsonrpc: "2.0", method: "call", params: { model: "sale.order.line", method: "search_read", args: [[["product_id", "=", prodId], ["state", "in", ["sale", "done"]]]], kwargs: { fields: ["order_id", "product_uom_qty", "price_unit", "create_date"], order: "create_date desc" } } };
    const purchasesPayload = { jsonrpc: "2.0", method: "call", params: { model: "purchase.order.line", method: "search_read", args: [[["product_id", "=", prodId], ["state", "in", ["purchase", "done"]]]], kwargs: { fields: ["order_id", "product_qty", "price_unit", "create_date"], order: "create_date desc" } } };
    const movesPayload = { jsonrpc: "2.0", method: "call", params: { model: "stock.move.line", method: "search_read", args: [[["product_id", "=", prodId], ["state", "=", "done"]]], kwargs: { fields: ["reference", "location_id", "location_dest_id", "qty_done", "date", "picking_id"], order: "date desc", limit: 200 } } };

    const [infoRes, salesRes, purchRes, movesRes] = await Promise.all([
      axios.post(`${ODOO_URL}/web/dataset/call_kw`, infoPayload, { headers: { 'Cookie': `session_id=${sessionId}` } }),
      axios.post(`${ODOO_URL}/web/dataset/call_kw`, salesPayload, { headers: { 'Cookie': `session_id=${sessionId}` } }),
      axios.post(`${ODOO_URL}/web/dataset/call_kw`, purchasesPayload, { headers: { 'Cookie': `session_id=${sessionId}` } }),
      axios.post(`${ODOO_URL}/web/dataset/call_kw`, movesPayload, { headers: { 'Cookie': `session_id=${sessionId}` } })
    ]);

    const compras = purchRes.data.result || [];
    const movs = movesRes.data.result || [];
    const info = infoRes.data.result && infoRes.data.result[0] ? infoRes.data.result[0] : {};

    const uniqueIcos = new Set();

    const purchaseIds = [...new Set(compras.filter(c => c.order_id).map(c => c.order_id[0]))];
    const purchasesMap = {};
    if (purchaseIds.length > 0) {
        try {
            const pRes = await axios.post(`${ODOO_URL}/web/dataset/call_kw`, {
                jsonrpc: "2.0", method: "call",
                params: { model: "purchase.order", method: "read", args: [purchaseIds, ["ico"]] }
            }, { headers: { 'Cookie': `session_id=${sessionId}` } });
            
            (pRes.data.result || []).forEach(po => {
                if (po.ico && String(po.ico).trim() !== '') {
                    purchasesMap[po.id] = String(po.ico).trim();
                    uniqueIcos.add(String(po.ico).trim());
                }
            });
        } catch (e) { console.log("Error leyendo purchase.order.ico"); }
    }
    compras.forEach(c => { c.ico = (c.order_id && purchasesMap[c.order_id[0]]) ? purchasesMap[c.order_id[0]] : '-'; });

    const pickingIds = [...new Set(movs.filter(m => m.picking_id).map(m => m.picking_id[0]))];
    const pickingsMap = {};
    if (pickingIds.length > 0) {
        try {
            const pickRes = await axios.post(`${ODOO_URL}/web/dataset/call_kw`, {
                jsonrpc: "2.0", method: "call",
                params: { model: "stock.picking", method: "read", args: [pickingIds, ["ico"]] }
            }, { headers: { 'Cookie': `session_id=${sessionId}` } });
            
            (pickRes.data.result || []).forEach(p => {
                if (p.ico && String(p.ico).trim() !== '') {
                    pickingsMap[p.id] = String(p.ico).trim();
                    uniqueIcos.add(String(p.ico).trim());
                }
            });
        } catch (e) { console.log("Error leyendo stock.picking.ico"); }
    }
    movs.forEach(m => { m.ico = (m.picking_id && pickingsMap[m.picking_id[0]]) ? pickingsMap[m.picking_id[0]] : '-'; });

    res.json({
        producto: { id: info.id, nombre: info.display_name, sku: info.default_code, foto: info.image_256, precio_lista: info.lst_price },
        ventas: salesRes.data.result || [], 
        compras: compras, 
        movimientos: movs,
        icos_registrados: Array.from(uniqueIcos)
    });

  } catch (error) { res.status(500).json({ error: "Error interno" }); }
});

// -------------------------------------------------------------------
// 5. ENDPOINT: OBTENER OPORTUNIDADES O MENSAJES DEL CRM DE ODOO
app.get('/api/crm-leads', async (req, res) => {
    try {
        const ODOO_API_KEY = req.headers['x-odoo-password'];
        if (!ODOO_API_KEY) return res.status(401).json({ error: "Acceso denegado" });

        const authPayload = { 
            jsonrpc: "2.0", 
            method: "call", 
            params: { db: ODOO_DB, login: ODOO_USER, password: ODOO_API_KEY } 
        };
        const authRes = await axios.post(`${ODOO_URL}/web/session/authenticate`, authPayload);
        let sessionId = null;
        if (authRes.headers['set-cookie']) {
            sessionId = authRes.headers['set-cookie'].find(c => c.startsWith('session_id=')).split(';')[0].split('=')[1];
        }

        try {
            const leadsPayload = {
                jsonrpc: "2.0", 
                method: "call",
                params: {
                    model: "crm.lead", 
                    method: "search_read",
                    args: [[]],
                    kwargs: { 
                        fields: ["id", "name", "email_from", "description", "create_date"], 
                        order: "create_date desc", 
                        limit: 30 
                    }
                }
            };
            const leadsRes = await axios.post(`${ODOO_URL}/web/dataset/call_kw`, leadsPayload, { 
                headers: { 'Cookie': `session_id=${sessionId}` } 
            });

            if (leadsRes.data.result) {
                return res.json(leadsRes.data.result);
            }
        } catch (crmErr) {
            console.log("No se pudo leer crm.lead, probando fallback a mail.message...", crmErr.message);
        }

        const mailPayload = {
            jsonrpc: "2.0",
            method: "call",
            params: {
                model: "mail.message",
                method: "search_read",
                args: [[["message_type", "=", "email"]]],
                kwargs: {
                    fields: ["id", "subject", "email_from", "body", "date"],
                    order: "date desc",
                    limit: 30
                }
            }
        };
        const mailRes = await axios.post(`${ODOO_URL}/web/dataset/call_kw`, mailPayload, {
            headers: { 'Cookie': `session_id=${sessionId}` }
        });

        const mensajes = (mailRes.data.result || []).map(m => ({
            id: m.id,
            name: m.subject || "Sin asunto",
            email_from: m.email_from || "",
            description: m.body || "",
            create_date: m.date
        }));

        res.json(mensajes);

    } catch (error) {
        console.error("Error obteniendo leads/mensajes:", error.message);
        res.status(500).json({ error: "Error interno al consultar Odoo: " + error.message });
    }
});

// -------------------------------------------------------------------
// 6. NUEVO ENDPOINT: RESPONDER CORREO DIRECTO EN EL CHATTER DE ODOO
// -------------------------------------------------------------------
app.post('/api/crm-responder', async (req, res) => {
    try {
        const ODOO_API_KEY = req.headers['x-odoo-password'];
        const { lead_id, mensaje } = req.body;
        
        if (!ODOO_API_KEY) return res.status(401).json({ error: "Acceso denegado" });

        const authPayload = { jsonrpc: "2.0", method: "call", params: { db: ODOO_DB, login: ODOO_USER, password: ODOO_API_KEY } };
        const authRes = await axios.post(`${ODOO_URL}/web/session/authenticate`, authPayload);
        let sessionId = null;
        if (authRes.headers['set-cookie']) sessionId = authRes.headers['set-cookie'].find(c => c.startsWith('session_id=')).split(';')[0].split('=')[1];

        const replyPayload = {
            jsonrpc: "2.0", method: "call",
            params: {
                model: "crm.lead", 
                method: "message_post",
                args: [[parseInt(lead_id)]],
                kwargs: { 
                    body: mensaje, 
                    message_type: "comment", 
                    subtype_xmlid: "mail.mt_comment" 
                }
            }
        };
        const replyRes = await axios.post(`${ODOO_URL}/web/dataset/call_kw`, replyPayload, { headers: { 'Cookie': `session_id=${sessionId}` } });
        res.json({ success: true, message_id: replyRes.data.result });
    } catch (error) {
        console.error("Error publicando respuesta en CRM:", error);
        res.status(500).json({ error: "Error enviando respuesta a Odoo" });
    }
});

// -------------------------------------------------------------------
// 7. ENDPOINT MCP PARA CODEX (SOLO LECTURA + EXPORTACIÓN LIBRO IVA AR)
// -------------------------------------------------------------------
const MODELOS_PERMITIDOS_GPT = new Set([
    "sale.order", "sale.order.line",
    "account.move", "account.move.line",
    "purchase.order", "purchase.order.line",
    "product.product", "product.template",
    "stock.quant", "stock.picking",
    "res.partner", "res.users", "crm.team", "crm.lead",
    "ir.attachment", "account.report", "res.company",
    "l10n_latam.document.type", "account.tax"
]);

async function autenticarOdoo(apiKey) {
    const authRes = await axios.post(`${ODOO_URL}/web/session/authenticate`, {
        jsonrpc: "2.0",
        method: "call",
        params: { db: ODOO_DB, login: ODOO_USER, password: apiKey }
    });

    let sessionId = null;
    if (authRes.headers['set-cookie']) {
        const c = authRes.headers['set-cookie'].find(c => c.startsWith('session_id='));
        if (c) sessionId = c.split(';')[0].split('=')[1];
    }
    if (!sessionId && authRes.data.result?.session_id) {
        sessionId = authRes.data.result.session_id;
    }
    return sessionId;
}

// Helper: arma un ZIP válido (Store, sin dependencias externas) con los TXT
function crearZipBuffer(archivos) {
    const crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        crcTable[i] = c >>> 0;
    }
    const crc32 = (buf) => {
        let crc = 0xFFFFFFFF;
        for (let i = 0; i < buf.length; i++) crc = crcTable[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
        return (crc ^ 0xFFFFFFFF) >>> 0;
    };

    const localHeaders = [];
    const centralHeaders = [];
    let offset = 0;

    for (const file of archivos) {
        const nameBuf = Buffer.from(file.name, 'utf8');
        const dataBuf = Buffer.from(file.content, 'latin1');
        const crc = crc32(dataBuf);

        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0, 6);
        local.writeUInt16LE(0, 8);
        local.writeUInt16LE(0, 10);
        local.writeUInt16LE(0, 12);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(dataBuf.length, 18);
        local.writeUInt32LE(dataBuf.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        local.writeUInt16LE(0, 28);

        localHeaders.push(local, nameBuf, dataBuf);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0, 8);
        central.writeUInt16LE(0, 10);
        central.writeUInt16LE(0, 12);
        central.writeUInt16LE(0, 14);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(dataBuf.length, 20);
        central.writeUInt32LE(dataBuf.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt16LE(0, 30);
        central.writeUInt16LE(0, 32);
        central.writeUInt16LE(0, 34);
        central.writeUInt16LE(0, 36);
        central.writeUInt32LE(0, 38);
        central.writeUInt32LE(offset, 42);

        centralHeaders.push(central, nameBuf);
        offset += 30 + nameBuf.length + dataBuf.length;
    }

    const centralDirBuf = Buffer.concat(centralHeaders);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(archivos.length, 8);
    eocd.writeUInt16LE(archivos.length, 10);
    eocd.writeUInt32LE(centralDirBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localHeaders, centralDirBuf, eocd]);
}

// Helper: genera los 2 TXT oficiales de AFIP (Libro IVA Digital / CITI Ventas) directo desde account.move
async function generarCitiVentasDesdeAsientos(headers, context, fecha_desde, fecha_hasta, company_id) {
    const domain = [
        ["state", "=", "posted"],
        ["move_type", "in", ["out_invoice", "out_refund"]],
        ["invoice_date", ">=", fecha_desde],
        ["invoice_date", "<=", fecha_hasta]
    ];
    if (company_id) domain.push(["company_id", "=", Number(company_id)]);

    const movesRes = await axios.post(`${ODOO_URL}/web/dataset/call_kw`, {
        jsonrpc: "2.0",
        method: "call",
        params: {
            model: "account.move",
            method: "search_read",
            args: [domain],
            kwargs: {
                fields: [
                    "id", "name", "invoice_date", "move_type", "partner_id",
                    "l10n_latam_document_type_id", "l10n_latam_document_number",
                    "amount_untaxed", "amount_tax", "amount_total",
                    "currency_id", "invoice_line_ids"
                ],
                order: "invoice_date asc, id asc",
                limit: 2000,
                context
            }
        }
    }, { headers });

    const moves = movesRes.data.result || [];
    const partnerIds = [...new Set(moves.filter(m => m.partner_id).map(m => m.partner_id[0]))];
    const docTypeIds = [...new Set(moves.filter(m => m.l10n_latam_document_type_id).map(m => m.l10n_latam_document_type_id[0]))];
    const moveIds = moves.map(m => m.id);

    const [partnersRes, docTypesRes, linesRes] = await Promise.all([
        partnerIds.length ? axios.post(`${ODOO_URL}/web/dataset/call_kw`, {
            jsonrpc: "2.0", method: "call",
            params: { model: "res.partner", method: "read", args: [partnerIds, ["name", "vat", "l10n_latam_identification_type_id"]], kwargs: { context } }
        }, { headers }) : Promise.resolve({ data: { result: [] } }),
        docTypeIds.length ? axios.post(`${ODOO_URL}/web/dataset/call_kw`, {
            jsonrpc: "2.0", method: "call",
            params: { model: "l10n_latam.document.type", method: "read", args: [docTypeIds, ["code", "name"]], kwargs: { context } }
        }, { headers }) : Promise.resolve({ data: { result: [] } }),
        moveIds.length ? axios.post(`${ODOO_URL}/web/dataset/call_kw`, {
            jsonrpc: "2.0", method: "call",
            params: {
                model: "account.move.line", method: "search_read",
                args: [[["move_id", "in", moveIds], ["display_type", "in", ["product", "tax"]]]],
                kwargs: { fields: ["move_id", "display_type", "price_subtotal", "balance", "tax_ids", "tax_line_id"], limit: 10000, context }
            }
        }, { headers }) : Promise.resolve({ data: { result: [] } })
    ]);

    const partnersMap = {};
    (partnersRes.data.result || []).forEach(p => { partnersMap[p.id] = p; });

    const docTypesMap = {};
    (docTypesRes.data.result || []).forEach(d => { docTypesMap[d.id] = String(d.code || "001").padStart(3, "0"); });

    // Obtener alícuotas de impuestos
    const allLines = linesRes.data.result || [];
    const taxIds = new Set();
    allLines.forEach(l => {
        if (l.tax_line_id) taxIds.add(l.tax_line_id[0]);
        (l.tax_ids || []).forEach(tid => taxIds.add(tid));
    });

    const taxesMap = {};
    if (taxIds.size > 0) {
        const taxesRes = await axios.post(`${ODOO_URL}/web/dataset/call_kw`, {
            jsonrpc: "2.0", method: "call",
            params: { model: "account.tax", method: "read", args: [[...taxIds], ["amount", "l10n_ar_vat_afip_code", "name"]], kwargs: { context } }
        }, { headers });
        (taxesRes.data.result || []).forEach(t => { taxesMap[t.id] = t; });
    }

    const fmtNum = (val, len) => {
        const cents = Math.round(Math.abs(Number(val || 0)) * 100);
        return String(cents).padStart(len, "0").slice(-len);
    };
    const fmtStr = (str, len) => String(str || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7E]/g, " ").padEnd(len, " ").slice(0, len);

    const cbteLines = [];
    const alicLines = [];
    const advertencias = [];

    for (const m of moves) {
        const fecha = String(m.invoice_date || fecha_desde).replace(/-/g, "");
        const tipoCbte = m.l10n_latam_document_type_id ? (docTypesMap[m.l10n_latam_document_type_id[0]] || "001") : "001";
        const rawNum = String(m.l10n_latam_document_number || m.name || "").replace(/\D/g, "");
        const pv = rawNum.length >= 12 ? rawNum.slice(-13, -8).padStart(5, "0") : (rawNum.slice(0, -8) || "1").padStart(5, "0");
        const nro = (rawNum.slice(-8) || "1").padStart(20, "0");

        const partner = m.partner_id ? partnersMap[m.partner_id[0]] : null;
        const vatDigits = String(partner?.vat || "").replace(/\D/g, "");
        let codDoc = "99";
        let nroDoc = "0".repeat(20);
        if (vatDigits.length === 11) {
            codDoc = "80"; // CUIT
            nroDoc = vatDigits.padStart(20, "0");
        } else if (vatDigits.length >= 7 && vatDigits.length <= 8) {
            codDoc = "96"; // DNI
            nroDoc = vatDigits.padStart(20, "0");
        } else if (Number(m.amount_total) >= 100000) {
            advertencias.push(`Comprobante ${m.name} sin CUIT/DNI válido (${partner?.name || "Sin cliente"})`);
        }

        const nombreCliente = fmtStr(partner?.name || "CONSUMIDOR FINAL", 30);

        // Agrupar alícuotas por comprobante
        const moveLines = allLines.filter(l => l.move_id && l.move_id[0] === m.id);
        const taxLines = moveLines.filter(l => l.display_type === "tax" && l.tax_line_id);
        const prodLines = moveLines.filter(l => l.display_type === "product");

        const alicPorCodigo = {};
        for (const tl of taxLines) {
            const tax = taxesMap[tl.tax_line_id[0]];
            if (!tax) continue;
            const afipCode = String(tax.l10n_ar_vat_afip_code || (tax.amount === 21 ? "5" : tax.amount === 10.5 ? "4" : tax.amount === 27 ? "6" : "3")).padStart(4, "0");
            const imp = Math.abs(Number(tl.balance || 0));
            const netoBase = prodLines
                .filter(pl => (pl.tax_ids || []).includes(tax.id))
                .reduce((acc, pl) => acc + Math.abs(Number(pl.price_subtotal || 0)), 0);

            if (!alicPorCodigo[afipCode]) alicPorCodigo[afipCode] = { neto: 0, impuesto: 0 };
            alicPorCodigo[afipCode].neto += netoBase || (tax.amount > 0 ? imp / (tax.amount / 100) : 0);
            alicPorCodigo[afipCode].impuesto += imp;
        }

        // Si es exento / no gravado (0 alícuotas de IVA)
        const codigosAlic = Object.keys(alicPorCodigo);
        if (codigosAlic.length === 0) {
            alicPorCodigo["0003"] = { neto: Math.abs(Number(m.amount_untaxed || 0)), impuesto: 0 };
        }

        const listaAlic = Object.entries(alicPorCodigo);
        for (const [codAlic, vals] of listaAlic) {
            alicLines.push(
                tipoCbte +
                pv +
                nro +
                fmtNum(vals.neto, 15) +
                codAlic +
                fmtNum(vals.impuesto, 15)
            );
        }

        const totalImpuesto = Object.values(alicPorCodigo).reduce((a, b) => a + b.impuesto, 0);
        const impExento = totalImpuesto === 0 ? Math.abs(Number(m.amount_untaxed || 0)) : 0;

        // Registro de 266 caracteres exactos de REGINFO_CV_VENTAS_CBTE
        cbteLines.push(
            fecha +                                   // 1-8: Fecha comprobante (8)
            tipoCbte +                                // 9-11: Tipo comprobante (3)
            pv +                                      // 12-16: Punto de venta (5)
            nro +                                     // 17-36: Número comprobante (20)
            nro +                                     // 37-56: Número comprobante hasta (20)
            codDoc +                                  // 57-58: Código documento comprador (2)
            nroDoc +                                  // 59-78: Número identificación comprador (20)
            nombreCliente +                           // 79-108: Apellido y nombre comprador (30)
            fmtNum(m.amount_total, 15) +              // 109-123: Importe total operación (15)
            fmtNum(0, 15) +                           // 124-138: No gravado (15)
            fmtNum(0, 15) +                           // 139-153: Percepción a no categorizados (15)
            fmtNum(impExento, 15) +                   // 154-168: Operaciones exentas (15)
            fmtNum(0, 15) +                           // 169-183: Percepciones impuestos nacionales (15)
            fmtNum(0, 15) +                           // 184-198: Percepciones IIBB (15)
            fmtNum(0, 15) +                           // 199-213: Percepciones impuestos municipales (15)
            fmtNum(0, 15) +                           // 214-228: Impuestos internos (15)
            "PES" +                                   // 229-231: Código moneda (3)
            "0001000000" +                            // 232-241: Tipo de cambio (10)
            String(listaAlic.length) +                // 242: Cantidad alícuotas IVA (1)
            (impExento > 0 ? "E" : "0") +             // 243: Código operación (1)
            fmtNum(0, 15) +                           // 244-258: Otros tributos (15)
            fecha                                     // 259-266: Fecha vencimiento pago (8)
        );
    }

    const txtCbte = cbteLines.join("\r\n") + (cbteLines.length ? "\r\n" : "");
    const txtAlic = alicLines.join("\r\n") + (alicLines.length ? "\r\n" : "");
    const zipBuffer = crearZipBuffer([
        { name: "REGINFO_CV_VENTAS_CBTE.txt", content: txtCbte },
        { name: "REGINFO_CV_VENTAS_ALICUOTAS.txt", content: txtAlic }
    ]);

    return {
        file_name: `Libro_IVA_Ventas_${fecha_desde}_${fecha_hasta}.zip`,
        file_type: "application/zip",
        base64_zip: zipBuffer.toString("base64"),
        comprobantes_procesados: moves.length,
        advertencias,
        txt_cbte_preview: txtCbte.slice(0, 1000),
        txt_alic_preview: txtAlic.slice(0, 1000)
    };
}

app.post('/mcp', async (req, res) => {
    const { id, method, params } = req.body || {};

    if (method === 'initialize') {
        return res.json({
            jsonrpc: "2.0",
            id,
            result: {
                protocolVersion: "2024-11-05",
                capabilities: { tools: {} },
                serverInfo: { name: "xfish-odoo-mcp", version: "2.0.0" }
            }
        });
    }

    if (method === 'notifications/initialized') {
        return res.status(200).end();
    }

    if (method === 'tools/list') {
        return res.json({
            jsonrpc: "2.0",
            id,
            result: {
                tools: [
                    {
                        name: "query_odoo",
                        description: "Consulta registros, adjuntos (ir.attachment), reportes (account.report) o totales agrupados en Odoo 18 (solo lectura). Usar read_group para sumar ventas o agrupar por vendedor/empresa, y search_read para listar registros.",
                        inputSchema: {
                            type: "object",
                            required: ["model"],
                            properties: {
                                model: {
                                    type: "string",
                                    description: "Ej: sale.order, sale.order.line, account.move, account.move.line, product.product, stock.quant, res.partner, crm.lead, ir.attachment, account.report, res.company"
                                },
                                odoo_method: {
                                    type: "string",
                                    enum: ["search_read", "read_group"],
                                    default: "search_read"
                                },
                                domain: {
                                    type: "array",
                                    items: {},
                                    description: "Filtro Odoo, ej: [['state','in',['sale','done']],['date_order','>=','2026-12-01']]"
                                },
                                fields: {
                                    type: "array",
                                    items: { type: "string" },
                                    description: "Campos a traer o sumar"
                                },
                                groupby: {
                                    type: "array",
                                    items: { type: "string" },
                                    description: "Solo para read_group, ej: ['user_id'] o ['company_id']"
                                },
                                limit: {
                                    type: "integer",
                                    default: 50
                                },
                                order: {
                                    type: "string",
                                    description: "Ej: date_order desc"
                                }
                            }
                        }
                    },
                    {
                        name: "exportar_libro_iva",
                        description: "Genera y descarga el ZIP del Libro IVA Digital / CITI argentino (con los TXT de Comprobantes y Alícuotas) desde Odoo 18 para un rango de fechas y compañía.",
                        inputSchema: {
                            type: "object",
                            required: ["fecha_desde", "fecha_hasta"],
                            properties: {
                                fecha_desde: { type: "string", description: "Formato YYYY-MM-DD, ej: 2026-12-01" },
                                fecha_hasta: { type: "string", description: "Formato YYYY-MM-DD, ej: 2026-12-31" },
                                tipo: { type: "string", enum: ["sale", "purchase"], default: "sale", description: "sale = Ventas, purchase = Compras" },
                                company_id: { type: "integer", description: "ID de la compañía (opcional)" },
                                report_id: { type: "integer", description: "ID exacto del account.report (opcional)" }
                            }
                        }
                    }
                ]
            }
        });
    }

    if (method === 'tools/call' && params?.name === 'query_odoo') {
        try {
            const ODOO_API_KEY = req.headers['x-odoo-password'];
            if (!ODOO_API_KEY) {
                return res.json({ jsonrpc: "2.0", id, error: { code: -32001, message: "Falta header x-odoo-password" } });
            }

            const {
                model,
                odoo_method = "search_read",
                domain = [],
                fields = ["name"],
                groupby = [],
                limit = 50,
                order
            } = params.arguments || {};

            if (!MODELOS_PERMITIDOS_GPT.has(model)) {
                return res.json({ jsonrpc: "2.0", id, error: { code: -32602, message: `Modelo '${model}' no permitido` } });
            }

            const sessionId = await autenticarOdoo(ODOO_API_KEY);
            const rpcPayload = odoo_method === "read_group"
                ? { jsonrpc: "2.0", method: "call", params: { model, method: "read_group", args: [domain, fields, groupby], kwargs: { lazy: false } } }
                : { jsonrpc: "2.0", method: "call", params: { model, method: "search_read", args: [domain], kwargs: { fields, limit: Math.min(Number(limit) || 50, 200), ...(order ? { order } : {}) } } };

            const odooRes = await axios.post(`${ODOO_URL}/web/dataset/call_kw`, rpcPayload, {
                headers: { 'Cookie': `session_id=${sessionId}` }
            });

            if (odooRes.data.error) {
                return res.json({
                    jsonrpc: "2.0",
                    id,
                    result: { content: [{ type: "text", text: `Error Odoo: ${odooRes.data.error.data?.message || "Consulta inválida"}` }], isError: true }
                });
            }

            const records = odooRes.data.result || [];
            return res.json({
                jsonrpc: "2.0",
                id,
                result: {
                    content: [{ type: "text", text: JSON.stringify({ count: records.length, records }) }]
                }
            });
        } catch (err) {
            return res.json({ jsonrpc: "2.0", id, error: { code: -32000, message: err.message } });
        }
    }

    if (method === 'tools/call' && params?.name === 'exportar_libro_iva') {
        try {
            const ODOO_API_KEY = req.headers['x-odoo-password'];
            if (!ODOO_API_KEY) {
                return res.json({ jsonrpc: "2.0", id, error: { code: -32001, message: "Falta header x-odoo-password" } });
            }

            const { fecha_desde, fecha_hasta, tipo = "sale", company_id, report_id } = params.arguments || {};
            const sessionId = await autenticarOdoo(ODOO_API_KEY);
            const headers = { 'Cookie': `session_id=${sessionId}` };
            const context = company_id ? { allowed_company_ids: [Number(company_id)] } : {};

            // Intento 1: descarga nativa del reporte de Odoo
            try {
                const targetReportId = report_id ? Number(report_id) : 23;
                const optsRes = await axios.post(`${ODOO_URL}/web/dataset/call_kw`, {
                    jsonrpc: "2.0",
                    method: "call",
                    params: {
                        model: "account.report",
                        method: "get_options",
                        args: [[targetReportId]],
                        kwargs: {
                            previous_options: { date: { date_from: fecha_desde, date_to: fecha_hasta, filter: "custom" } },
                            context
                        }
                    }
                }, { headers });

                const options = optsRes.data.result;
                if (options && Array.isArray(options.ar_vat_book_tax_types_available)) {
                    options.ar_vat_book_tax_types_available.forEach(t => { t.selected = (t.id === tipo); });
                }

                const exportRes = await axios.post(`${ODOO_URL}/web/dataset/call_kw`, {
                    jsonrpc: "2.0",
                    method: "call",
                    params: {
                        model: "account.report",
                        method: "export_file",
                        args: [[targetReportId], options, "export_vat_book"],
                        kwargs: { context }
                    }
                }, { headers });

                const action = exportRes.data.result;
                if (action?.data) {
                    const sessionInfoRes = await axios.post(`${ODOO_URL}/web/session/get_session_info`, {
                        jsonrpc: "2.0", method: "call", params: {}
                    }, { headers });
                    const csrfToken = sessionInfoRes.data?.result?.csrf_token || "";

                    const form = new FormData();
                    form.append("model", action.data.model || "account.report");
                    form.append("options", typeof action.data.options === "string" ? action.data.options : JSON.stringify(action.data.options));
                    form.append("output_format", action.data.output_format || "export_vat_book");
                    if (csrfToken) form.append("csrf_token", csrfToken);

                    const downloadRes = await axios.post(`${ODOO_URL}/account_reports`, form, {
                        headers,
                        responseType: 'arraybuffer'
                    });

                    const base64Zip = Buffer.from(downloadRes.data).toString('base64');
                    return res.json({
                        jsonrpc: "2.0",
                        id,
                        result: {
                            content: [{
                                type: "text",
                                text: JSON.stringify({
                                    origen: "odoo_native",
                                    file_name: `Libro_IVA_${tipo}_${fecha_desde}_${fecha_hasta}.zip`,
                                    file_type: "application/zip",
                                    base64_zip: base64Zip
                                })
                            }]
                        }
                    });
                }
            } catch (nativeErr) {
                console.log("Descarga nativa /account_reports falló, generando CITI desde asientos:", nativeErr.message);
            }

            // Intento 2 (Fallback automático): generar ZIP oficial CITI desde account.move y account.move.line
            if (tipo === "sale") {
                const citiResult = await generarCitiVentasDesdeAsientos(headers, context, fecha_desde, fecha_hasta, company_id);
                return res.json({
                    jsonrpc: "2.0",
                    id,
                    result: {
                        content: [{
                            type: "text",
                            text: JSON.stringify({
                                origen: "odoo_account_move_citi",
                                ...citiResult
                            })
                        }]
                    }
                });
            }

            return res.json({
                jsonrpc: "2.0",
                id,
                result: { content: [{ type: "text", text: "No se pudo descargar el reporte nativo de compras." }], isError: true }
            });
        } catch (err) {
            return res.json({
                jsonrpc: "2.0",
                id,
                result: { content: [{ type: "text", text: `Error generando Libro IVA / CITI: ${err.message}` }], isError: true }
            });
        }
    }

    return res.status(400).json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Método no soportado" } });
});

const PORT = process.env.PORT || 10000;
app.listen(PORT, () => console.log(`Servidor en puerto ${PORT}`));
