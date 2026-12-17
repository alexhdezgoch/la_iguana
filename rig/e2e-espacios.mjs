// Recorrido de espacios por cliente en el banco de pruebas (bash rig/reset.sh && bash rig/arrancar.sh).
// Uso: node rig/e2e-espacios.mjs [carpeta-capturas]. En el banco no hay /api/acceso: el enlace sale con error, y está bien.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const dir = process.argv[2] ?? 'rig/.run';
const base = 'http://127.0.0.1:5173';
let fallas = 0;
const ok = (c, t) => { console.log(`${c ? 'ok   ' : 'FALLA'} ${t}`); if (!c) fallas++; };

const nav = await chromium.launch();
async function entrar(usuario) {
  const ctx = await nav.newContext({ viewport: { width: 1360, height: 900 } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => { console.log('página: ' + e.message); fallas++; });
  await p.addInitScript(() => { const s = Storage.prototype.getItem; Storage.prototype.getItem = function (k) { return String(k).includes('recorrido') ? '1' : s.call(this, k); }; });
  await p.goto(base + '/');
  await p.fill('input[name=email]', `${usuario}@rig.test`);
  await p.fill('input[name=password]', 'iguana-rig');
  await p.click('button[type=submit]');
  await p.waitForSelector('.app', { timeout: 15000 });
  return p;
}

// --- admin maestro ---
const a = await entrar('admin');
ok(await a.getByRole('link', { name: 'Espacios de clientes' }).count() === 1, 'admin maestro ve "Espacios de clientes"');
ok(await a.locator('.espacio-sw').count() === 1, 'admin maestro ve el selector de espacio');
await a.goto(base + '/espacios', { waitUntil: 'networkidle' });
await a.getByRole('button', { name: 'Nuevo espacio de cliente' }).click();
await a.getByPlaceholder('Ej. Comando Rosales').fill('Comando Prueba');
await a.getByPlaceholder('Ej. Lucía Gómez').fill('Ana Cliente');
await a.getByPlaceholder('lucia@cliente.com').fill('ana@cliente.test');
await a.getByRole('button', { name: 'Crear espacio' }).click();
await a.getByText('Espacio de Comando Prueba creado').waitFor({ timeout: 10000 });
await a.waitForTimeout(800);
ok(await a.getByRole('cell', { name: /Comando Prueba/ }).count() >= 1, 'el espacio nuevo aparece en la lista');
ok(await a.getByRole('cell', { name: 'ana@cliente.test' }).count() === 1, 'con su administración');
await a.screenshot({ path: `${dir}/espacios-lista.png` });
await a.getByRole('button', { name: 'Entrar y crear su primera campaña' }).click();
await a.waitForURL(base + '/', { timeout: 10000 });
await a.waitForSelector('.app');
await a.waitForTimeout(1200);
ok((await a.locator('.espacio-sw summary').innerText()).includes('Comando Prueba'), 'al entrar, el selector muestra el espacio del cliente');
ok(await a.getByText('Presidenciales', { exact: false }).count() === 0, 'dentro del cliente no se ve nada de Wana');
await a.screenshot({ path: `${dir}/espacio-cliente-vacio.png` });
await a.goto(base + '/configuracion', { waitUntil: 'networkidle' });
ok(await a.getByText('ana@cliente.test').count() >= 1, 'Equipo del cliente muestra a su administración');
ok(await a.getByText('Administrador', { exact: true }).count() >= 1, 'con el rol "Administrador"');
await a.screenshot({ path: `${dir}/espacio-cliente-equipo.png` });
// volver a Wana
await a.locator('.espacio-sw summary').click();
await a.getByRole('button', { name: /Brújula/ }).click();
await a.waitForURL(base + '/'); await a.waitForSelector('.app'); await a.waitForTimeout(1200);
ok((await a.locator('.espacio-sw summary').innerText()).includes('Brújula'), 'de vuelta en el espacio de Wana');

// --- admin del cliente (otra-org) ---
const c = await entrar('ajeno');
await c.waitForTimeout(1000);
ok(await c.getByRole('link', { name: 'Espacios de clientes' }).count() === 0, 'admin del cliente no ve "Espacios de clientes"');
ok(await c.locator('.espacio-sw').count() === 0, 'admin del cliente no ve selector de espacio');
await c.goto(base + '/nueva-campana', { waitUntil: 'networkidle' });
ok(new URL(c.url()).pathname === '/nueva-campana', 'admin del cliente puede crear campañas');
await c.goto(base + '/configuracion?tab=terminos', { waitUntil: 'networkidle' });
ok(await c.getByText('Términos y cuentas').count() === 0, 'admin del cliente no ve Términos y cuentas');
ok(await c.getByRole('button', { name: 'Agregar persona' }).count() === 1, 'admin del cliente puede agregar personas');
await c.screenshot({ path: `${dir}/cliente-admin-equipo.png` });

await nav.close();
console.log(fallas ? `${fallas} fallas` : 'todo bien');
process.exit(fallas ? 1 : 0);
