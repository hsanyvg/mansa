const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const serviceAccount = require('../../serviceAccountKey.json');

initializeApp({ credential: cert(serviceAccount) });
const db = getFirestore();

async function check() {
  const baneenUid = 'gfSKczrTvLYZTcLXUdPfQeGQk0t2';
  const ordersSnap = await db.collection('users').doc(baneenUid).collection('orders').get();
  console.log('Baneen own orders count:', ordersSnap.size);
  ordersSnap.forEach(d => console.log(d.id, d.data().status, d.data().customerName));

  // Also check admin orders
  const adminUid = 'guAXkcygceeBkpwtFdf1n8O3dRX2';
  const adminOrdersSnap = await db.collection('users').doc(adminUid).collection('orders').limit(5).get();
  console.log('Admin orders sample:');
  adminOrdersSnap.forEach(d => console.log(d.id, 'Status:', d.data().status, 'Updated:', d.data().updatedAt?.toDate?.() || d.data().updatedAt));
}

check().then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); });
