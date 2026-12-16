// Recorrido en el navegador: poner un reporte en cola, ver que la IA lo redacta, revisarlo y aprobarlo.
// /api/redactar se atiende aquí mismo con la función real y un modelo doble (no llama a Anthropic).
// Uso: bash rig/reset.sh && bash rig/arrancar.sh && node rig/e2e-revision.mjs
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const { chromium } = createRequire(import.meta.url)('playwright');

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const firmar = (p) => { const c = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(p)}`; return `${c}.${crypto.createHmac('sha256', 'rig-secreto-local').update(c).digest('base64url')}`; };
await build({ entryPoints: ['api/redactar.ts'], outfile: 'rig/.run/redactar.mjs', bundle: true, format: 'esm', platform: 'node', packages: 'external', logLevel: 'error' });
const { manejar } = await import(`./.run/redactar.mjs?${Date.now()}`);
const doble = { beta: { messages: { create: async (p) => {
  const ids = [...p.messages[0].content.matchAll(/- id "([^"]+)"/g)].map((m) => m[1]);
  const secciones = ids.map((id) => id === 'reco'
    ? { id, texto: '', puntos: [{ texto: 'Responder hoy a la narrativa en contra que más crece.', por_que: 'Es la de mayor volumen en contra.', que_hacer: 'Publicar un mensaje propio y medir mañana.' }], confianza: 'media', motivo_confianza: 'Hay pocas narrativas con datos.' }
    : { id, texto: 'La figura propia lidera la conversación del periodo. El sentimiento es mixto y hay 3 narrativas en contra activas.', puntos: [], confianza: 'alta', motivo_confianza: 'Las cifras del corte son claras.' });
  return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ secciones }) }] };
} } } };

const base = 'http://127.0.0.1:5173';
const nav = await chromium.launch();
const pagina = await nav.newPage({ viewport: { width: 1440, height: 1000 } });
const errores = [];
pagina.on('pageerror', (e) => errores.push(e.message));
await pagina.route('**/api/redactar', async (ruta) => {
  const req = ruta.request();
  const r = await manejar(new Request('http://x/api/redactar', { method: 'POST', headers: req.headers(), body: req.postData() }), { anthropic: doble, supabaseUrl: 'http://127.0.0.1:54321', supabaseAnon: firmar({ role: 'anon', iss: 'rig', exp: 4102444800 }) });
  await ruta.fulfill({ status: r.status, contentType: 'application/json', body: await r.text() });
});

await pagina.goto(base + '/');
await pagina.fill('input[name=email]', 'analista@rig.test');
await pagina.fill('input[name=password]', 'iguana-rig');
await pagina.click('button[type=submit]');
await pagina.waitForSelector('.app');
await pagina.goto(base + '/c/presidenciales/reportes?ver=pres-rep-diario', { waitUntil: 'networkidle' });
await pagina.screenshot({ path: 'rig/.run/rev-1-editor.png' });
await pagina.getByRole('button', { name: /Redactar ahora|Poner en cola/ }).first().click();
await pagina.waitForSelector('text=Análisis para revisar', { timeout: 15000 });
await pagina.waitForSelector('text=Borrador IA', { timeout: 20000 });
await pagina.waitForTimeout(500);
await pagina.screenshot({ path: 'rig/.run/rev-2-borrador.png', fullPage: true });
const aprobar = pagina.getByRole('button', { name: /^Aprobar/ });
const bloqueado = await aprobar.isDisabled();
// Corregir el primer texto y marcar todo como revisado.
const ta = pagina.getByRole('textbox', { name: 'Texto de Lo esencial' });
await ta.fill('La figura propia lidera la conversación. Texto corregido por el analista.');
while (await pagina.getByRole('button', { name: 'Marcar revisada' }).count()) {
  await pagina.getByRole('button', { name: 'Marcar revisada' }).first().click();
  await pagina.waitForTimeout(400);
}
await pagina.waitForSelector('text=3 de 3 revisadas', { timeout: 5000 });
const libre = !(await aprobar.isDisabled());
await pagina.screenshot({ path: 'rig/.run/rev-3-revisado.png', fullPage: true });
await aprobar.click();
await pagina.waitForTimeout(1200);
await pagina.screenshot({ path: 'rig/.run/rev-4-aprobado.png', fullPage: true });
const estado = await pagina.locator('.rep-pane-head').first().innerText();
console.log(JSON.stringify({ bloqueado_antes: bloqueado, libre_despues: libre, estado, errores }, null, 1));
await nav.close();
process.exit(bloqueado && libre && !errores.length ? 0 : 1);
