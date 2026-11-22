const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const serviceAccount = require('../../serviceAccountKey.json');

initializeApp({ credential: cert(serviceAccount) });
const db = getFirestore();

async function syncMappingNames() {
  const adminUid = 'guAXkcygceeBkpwtFdf1n8O3dRX2';
  const suSnap = await db.collection('users').doc(adminUid).collection('system_users').get();
  
  for (const doc of suSnap.docs) {
    const data = doc.data();
    const uid = doc.id;
    console.log('Syncing ' + data.name + ' (' + uid + ')...');
    
    const mappingRef = db.collection('employee_mappings').doc(uid);
    await mappingRef.set({
      name: data.name,
      adminUid: adminUid,
      employeeId: data.linkedEmployeeId || '',
      email: data.email || '',
      permissions: data.permissions || { canChangeOrderStatus: true, canDeleteOrders: false }
    }, { merge: true });
  }
  
  console.log('--- Verification ---');
  const snap = await db.collection('employee_mappings').get();
  snap.forEach(d => console.log(d.id, '->', d.data()));
}

syncMappingNames().then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); });
