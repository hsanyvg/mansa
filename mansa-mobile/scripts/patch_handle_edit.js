const fs = require('fs');
const path = require('path');

const filePath = path.join(__dirname, '..', 'App.js');
let content = fs.readFileSync(filePath, 'utf8');

const targetStr = 'const handleEditSubmit = async () => {\r\n    setHasAttemptedSubmit(true);';
const targetStrLF = 'const handleEditSubmit = async () => {\n    setHasAttemptedSubmit(true);';

if (content.includes(targetStr)) {
  content = content.replace(targetStr, 'const handleEditSubmit = async () => {\r\n    setHasAttemptedSubmit(true);\r\n    const targetAdmin = adminUid || \'guAXkcygceeBkpwtFdf1n8O3dRX2\';');
} else if (content.includes(targetStrLF)) {
  content = content.replace(targetStrLF, 'const handleEditSubmit = async () => {\n    setHasAttemptedSubmit(true);\n    const targetAdmin = adminUid || \'guAXkcygceeBkpwtFdf1n8O3dRX2\';');
}

content = content.replace("doc(db, 'users', adminUid, 'orders', editingOrderId)", "doc(db, 'users', targetAdmin, 'orders', String(editingOrderId))");
content = content.replace("collection(db, 'users', adminUid, 'orders', editingOrderId.toString(), 'logs')", "collection(db, 'users', targetAdmin, 'orders', String(editingOrderId), 'logs')");
content = content.replace(/doc\(db, 'users', adminUid, 'products',/g, "doc(db, 'users', targetAdmin, 'products',");

fs.writeFileSync(filePath, content, 'utf8');
console.log('SUCCESS_PATCHED_HANDLE_EDIT');
