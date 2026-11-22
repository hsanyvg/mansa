const fs = require('fs');
const path = require('path');

const filePath = path.join(__dirname, '..', 'mansa-mobile', 'App.js');
let content = fs.readFileSync(filePath, 'utf8');

const target1 = 'checkUpdates();\r\n  }, []);';
const replacement1 = `checkUpdates();
  }, []);

  const handleManualCheckUpdates = async () => {
    try {
      if (__DEV__) {
        Alert.alert('وضع التطوير', 'أنت حالياً في وضع التطوير المحلي.');
        return;
      }
      const update = await Updates.checkForUpdateAsync();
      if (update.isAvailable) {
        Alert.alert('تحديث متوفر 🚀', 'تم العثور على تحديث جديد، جارٍ التحميل الآن...');
        await Updates.fetchUpdateAsync();
        await Updates.reloadAsync();
      } else {
        Alert.alert('أحدث إصدار ✨', 'أنت تستخدم أحدث نسخة محدثة من التطبيق بالفعل.');
      }
    } catch (err) {
      Alert.alert('فحص التحديثات', 'التطبيق يعمل بآخر نسخة، أو تعذر الاتصال بخادم التحديثات.');
    }
  };`.replace(/\n/g, '\r\n');

if (!content.includes(target1)) {
  console.error('Target 1 not found');
  process.exit(1);
}
content = content.replace(target1, replacement1);

const target2 = `<Text style={styles.settingValue}>v1.2.0 (رقم البناء 48)</Text>\r\n              </View>`;
const replacement2 = `<Text style={styles.settingValue}>v1.2.0 (رقم البناء 48)</Text>
              </View>
              <TouchableOpacity 
                style={[styles.profileSwitchBtn, { backgroundColor: 'rgba(59, 130, 246, 0.1)', borderColor: '#3b82f6', marginTop: 10 }]} 
                onPress={handleManualCheckUpdates}
              >
                <Text style={[styles.profileSwitchBtnText, { color: '#3b82f6' }]}>🔄 فحص التحديثات الآن</Text>
              </TouchableOpacity>`.replace(/\n/g, '\r\n');

if (!content.includes(target2)) {
  console.error('Target 2 not found');
  process.exit(1);
}
content = content.replace(target2, replacement2);

fs.writeFileSync(filePath, content, 'utf8');
console.log('App.js patched successfully!');
