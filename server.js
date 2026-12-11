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
    "ir.attachment", "account.report", "res.company"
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

app.post('/mcp', async (req, res) => {
    const { id, method, params } = req.body || {};

    if (method === 'initialize') {
        return res.json({
            jsonrpc: "2.0",
            id,
            result: {
                protocolVersion: "2024-11-05",
                capabilities: { tools: {} },
                serverInfo: { name: "xfish-odoo-mcp", version: "1.7.0" }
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
                                    description: "Ej: sale.order, sale.order.line, account.move, product.product, stock.quant, res.partner, crm.lead, ir.attachment, account.report, res.company"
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
                        description: "Genera y descarga el ZIP del Libro IVA Digital / CITI argentino desde Odoo 18 para un rango de fechas y tipo (ventas o compras).",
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
        const errores = [];
        try {
            const ODOO_API_KEY = req.headers['x-odoo-password'];
            if (!ODOO_API_KEY) {
                return res.json({ jsonrpc: "2.0", id, error: { code: -32001, message: "Falta header x-odoo-password" } });
            }

            const { fecha_desde, fecha_hasta, tipo = "sale", company_id, report_id } = params.arguments || {};
            const sessionId = await autenticarOdoo(ODOO_API_KEY);
            const headers = { 'Cookie': `session_id=${sessionId}` };
            const context = company_id ? { allowed_company_ids: [Number(company_id)] } : {};

            let targetReportId = report_id ? Number(report_id) : null;

            if (!targetReportId) {
                const repRes = await axios.post(`${ODOO_URL}/web/dataset/call_kw`, {
                    jsonrpc: "2.0",
                    method: "call",
                    params: {
                        model: "account.report",
                        method: "search_read",
                        args: [["|", ["name", "ilike", "VAT book"], ["name", "ilike", "Libro de IVA"]]],
                        kwargs: { fields: ["id", "name"], limit: 10, context }
                    }
                }, { headers });

                const reportes = repRes.data.result || [];
                const report = reportes.find(r =>
                    tipo === "purchase"
                        ? /compra|purchase/i.test(r.name)
                        : /venta|sale/i.test(r.name)
                ) || reportes[0];

                if (!report) {
                    return res.json({
                        jsonrpc: "2.0",
                        id,
                        result: { content: [{ type: "text", text: "No se encontró el reporte 'VAT book' / 'Libro de IVA' en account.report." }], isError: true }
                    });
                }
                targetReportId = report.id;
            }

            // 1. Obtener opciones nativas de Odoo
            const optsRes = await axios.post(`${ODOO_URL}/web/dataset/call_kw`, {
                jsonrpc: "2.0",
                method: "call",
                params: {
                    model: "account.report",
                    method: "get_options",
                    args: [[targetReportId]],
                    kwargs: {
                        previous_options: {
                            date: { date_from: fecha_desde, date_to: fecha_hasta, filter: "custom" }
                        },
                        context
                    }
                }
            }, { headers });

            if (optsRes.data.error) {
                throw new Error(`get_options falló: ${optsRes.data.error.data?.message || JSON.stringify(optsRes.data.error)}`);
            }

            const options = optsRes.data.result;
            if (options && Array.isArray(options.ar_vat_book_tax_types_available)) {
                options.ar_vat_book_tax_types_available.forEach(t => {
                    t.selected = (t.id === tipo);
                });
            }
            if (options && Array.isArray(options.tax_types)) {
                options.tax_types.forEach(t => {
                    t.selected = (t.id === tipo);
                });
            }

            // 2. Ejecutar export_file para obtener la acción exacta de Odoo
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

            if (exportRes.data.error) {
                throw new Error(`export_file falló: ${exportRes.data.error.data?.message || JSON.stringify(exportRes.data.error)}`);
            }

            const action = exportRes.data.result;
            const outputFormat = action?.data?.output_format || "export_vat_book";
            const finalOptions = action?.data?.options
                ? (typeof action.data.options === "string" ? JSON.parse(action.data.options) : action.data.options)
                : options;

            // 3A. Intentar vía RPC usando el nombre real de outputFormat (ej. export_ar_vat_book)
            const metodosRpc = [...new Set([outputFormat, "export_ar_vat_book", "export_vat_book"])];
            for (const metodoRpc of metodosRpc) {
                try {
                    const directRes = await axios.post(`${ODOO_URL}/web/dataset/call_kw`, {
                        jsonrpc: "2.0",
                        method: "call",
                        params: {
                            model: "l10n_ar.tax.report.handler",
                            method: metodoRpc,
                            args: [[], finalOptions],
                            kwargs: { context }
                        }
                    }, { headers });

                    if (directRes.data.error) {
                        errores.push(`handler.${metodoRpc}: ${directRes.data.error.data?.message || directRes.data.error.message}`);
                        continue;
                    }

                    const fileInfo = directRes.data.result;
                    if (fileInfo && fileInfo.file_content) {
                        const base64Zip = Buffer.isBuffer(fileInfo.file_content)
                            ? fileInfo.file_content.toString('base64')
                            : String(fileInfo.file_content);

                        return res.json({
                            jsonrpc: "2.0",
                            id,
                            result: {
                                content: [{
                                    type: "text",
                                    text: JSON.stringify({
                                        file_name: fileInfo.file_name || `libro_iva_${fecha_desde}_${fecha_hasta}.zip`,
                                        file_type: fileInfo.file_type || "zip",
                                        base64_zip: base64Zip
                                    })
                                }]
                            }
                        });
                    }
                } catch (rpcErr) {
                    errores.push(`handler.${metodoRpc} exception: ${rpcErr.message}`);
                }
            }

            // 3B. Fallback HTTP contra /account_reports con token CSRF extraído de la sesión
            const sessionInfoRes = await axios.post(`${ODOO_URL}/web/session/get_session_info`, {
                jsonrpc: "2.0",
                method: "call",
                params: {}
            }, { headers });

            let csrfToken = sessionInfoRes.data?.result?.csrf_token || "";
            if (!csrfToken) {
                const webRes = await axios.get(`${ODOO_URL}/web`, { headers });
                const csrfMatch = String(webRes.data).match(/csrf_token["']?\s*[:=]\s*["']([^"']+)["']/);
                csrfToken = csrfMatch ? csrfMatch[1] : "";
            }

            const form = new FormData();
            form.append("model", action?.data?.model || "account.report");
            form.append("options", typeof action?.data?.options === "string" ? action.data.options : JSON.stringify(finalOptions));
            form.append("output_format", outputFormat);
            if (csrfToken) form.append("csrf_token", csrfToken);

            const downloadRes = await axios.post(`${ODOO_URL}/account_reports`, form, {
                headers,
                responseType: 'arraybuffer'
            });

            const contentDisposition = downloadRes.headers['content-disposition'] || "";
            const fileNameMatch = contentDisposition.match(/filename\*?=(?:UTF-8''|")?([^";\n]+)/i);
            const fileName = fileNameMatch ? decodeURIComponent(fileNameMatch[1].replace(/"/g, "")) : `libro_iva_${fecha_desde}_${fecha_hasta}.zip`;
            const base64Zip = Buffer.from(downloadRes.data).toString('base64');

            return res.json({
                jsonrpc: "2.0",
                id,
                result: {
                    content: [{
                        type: "text",
                        text: JSON.stringify({
                            file_name: fileName,
                            file_type: downloadRes.headers['content-type'] || "application/zip",
                            base64_zip: base64Zip
                        })
                    }]
                }
            });
        } catch (err) {
            let detalle = `action_output_format=${errores.join(" || ")} | ${err.message}`;
            if (err.response?.data) {
                const raw = Buffer.isBuffer(err.response.data)
                    ? err.response.data.toString('utf8')
                    : JSON.stringify(err.response.data);
                // Limpiar HTML y tomar el final donde Odoo imprime el Traceback de Python
                const textoLimpio = raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
                detalle += ` | Traceback Odoo (${err.response.status}): ${textoLimpio.slice(-1800)}`;
            }
            return res.json({
                jsonrpc: "2.0",
                id,
                result: { content: [{ type: "text", text: detalle }], isError: true }
            });
        }
    }

    return res.status(400).json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Método no soportado" } });
});

const PORT = process.env.PORT || 10000;
app.listen(PORT, () => console.log(`Servidor en puerto ${PORT}`));
