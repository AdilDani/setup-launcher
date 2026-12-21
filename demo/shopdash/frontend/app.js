// Loads the orders from the backend and fills the dashboard.
const money = (n) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

async function load() {
  const res = await fetch('http://localhost:5000/api/orders');
  const orders = await res.json();
  document.getElementById('count').textContent = orders.length;
  document.getElementById('revenue').textContent = money(orders.reduce((s, o) => s + o.total, 0));
  document.getElementById('pending').textContent = orders.filter((o) => o.status !== 'Shipped').length;
  document.getElementById('rows').innerHTML = orders
    .map((o) => `<tr><td>#${o.id}</td><td>${o.customer}</td><td>${o.items}</td><td>${money(o.total)}</td><td><span class="s ${o.status.toLowerCase()}">${o.status}</span></td></tr>`)
    .join('');
}

load().catch(() => {
  document.getElementById('rows').innerHTML = '<tr><td colspan="5">The API is not running yet.</td></tr>';
});
