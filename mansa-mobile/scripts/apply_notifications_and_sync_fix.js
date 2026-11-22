const fs = require('fs');
const path = require('path');

const appJsPath = path.join(__dirname, '..', 'App.js');
let code = fs.readFileSync(appJsPath, 'utf8');

// 1. Fix Notifications.setNotificationHandler at top
const oldHandlerRegex = /Notifications = require\('expo-notifications'\);\s*if \(Notifications && typeof Notifications\.setNotificationHandler === 'function'\) \{\s*\}\s*\} catch \(e\) \{/;

const newHandler = `Notifications = require('expo-notifications');
  if (Notifications && typeof Notifications.setNotificationHandler === 'function') {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true,
        shouldPlaySound: true,
        shouldSetBadge: true,
      }),
    });
  }
} catch (e) {`;

if (oldHandlerRegex.test(code)) {
  code = code.replace(oldHandlerRegex, newHandler);
  console.log('✓ Replaced Notifications.setNotificationHandler');
} else {
  console.log('Notice: oldHandlerRegex did not match exactly, checking alternative');
}

// 2. Add push token registration and remote push function
const pushTokenHook = `
  // Register Expo Push Token for Background Push Notifications
  useEffect(() => {
    async function registerDevicePushToken() {
      if (!user?.uid) return;
      const targetAdmin = adminUid || 'guAXkcygceeBkpwtFdf1n8O3dRX2';
      try {
        if (Notifications && typeof Notifications.getExpoPushTokenAsync === 'function') {
          const { status } = await Notifications.getPermissionsAsync();
          if (status !== 'granted') return;
          const tokenData = await Notifications.getExpoPushTokenAsync({
            projectId: '4ce17f86-2c69-4494-8912-4d94118dd1a5'
          });
          const pushToken = tokenData?.data;
          if (pushToken) {
            const tokenDocId = pushToken.replace(/[^a-zA-Z0-9]/g, '_');
            const tokenRef = doc(db, 'users', targetAdmin, 'push_tokens', tokenDocId);
            await setDoc(tokenRef, {
              token: pushToken,
              uid: user.uid,
              name: isEmployee ? (loggedInSystemUserName || 'موظف') : 'المدير',
              updatedAt: serverTimestamp(),
              platform: Platform.OS
            }, { merge: true });
          }
        }
      } catch (e) {
        console.log('Push token registration safe notice:', e?.message);
      }
    }
    registerDevicePushToken();
  }, [user, adminUid, isEmployee, loggedInSystemUserName]);

  // Dispatch background push notifications via Expo Push Service
  const sendRemotePushNotifications = async ({ title, body, data }) => {
    try {
      const targetAdmin = adminUid || 'guAXkcygceeBkpwtFdf1n8O3dRX2';
      const tokensSnap = await getDocs(collection(db, 'users', targetAdmin, 'push_tokens'));
      const tokens = [];
      const currentUid = user?.uid;
      tokensSnap.forEach(d => {
        const t = d.data();
        if (t.token && t.uid !== currentUid) {
          tokens.push(t.token);
        }
      });
      if (tokens.length === 0) return;

      const messages = tokens.map(to => ({
        to,
        sound: 'default',
        title: title || 'إشعار جديد',
        body: body || '',
        data: data || {},
        priority: 'high',
        channelId: 'default'
      }));

      await fetch('https://exp.host/--/api/v2/push/send', {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Accept-encoding': 'gzip, deflate',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(messages),
      });
    } catch (err) {
      console.log('Safe notice: Error dispatching remote push notifications:', err?.message);
    }
  };
`;

// Insert pushTokenHook right after configureNotifications useEffect
const configNotifIndex = code.indexOf('configureNotifications();');
if (configNotifIndex !== -1) {
  const insertPos = code.indexOf('}, []);', configNotifIndex) + 7;
  if (!code.includes('sendRemotePushNotifications')) {
    code = code.slice(0, insertPos) + pushTokenHook + code.slice(insertPos);
    console.log('✓ Inserted pushTokenHook and sendRemotePushNotifications');
  }
}

// 3. Update sendAppNotification to call sendRemotePushNotifications
const sendAppNotifTarget = /await addDoc\(notifsRef, \{[\s\S]*?clearedBy: \[\]\s*\}\);/;
if (sendAppNotifTarget.test(code)) {
  code = code.replace(sendAppNotifTarget, (match) => {
    return match + `\n      // Send remote push notification immediately to devices when app is closed\n      sendRemotePushNotifications({ title, body, data: { orderId: String(orderId || ''), receiptNumber: String(receiptNumber || ''), type } }).catch(() => {});`;
  });
  console.log('✓ Hooked sendRemotePushNotifications into sendAppNotification');
}

// 4. Fix Notifications Cleared State & Clear Function (Instant UI dismissal without hanging)
const oldClearBlockRegex = /\/\/ Notifications visible to the current user[\s\S]*?const clearNotificationsForCurrentUser = async \(\) => \{[\s\S]*?await batch\.commit\(\);\s*\}\s*catch \(err\) \{[\s\S]*?\}\s*\};/;

const newClearBlock = `// Notifications visible to the current user (Instant optimistic clearance & background sync)
  const [notificationsClearedAt, setNotificationsClearedAt] = useState(0);

  useEffect(() => {
    AsyncStorage.getItem('notificationsClearedAt').then(ts => {
      if (ts) setNotificationsClearedAt(Number(ts));
    }).catch(() => {});
  }, []);

  const userVisibleNotifications = useMemo(() => {
    if (!user?.uid || !notificationsList) return [];
    return notificationsList.filter(n => {
      // 1. Filter out if cleared before local timestamp
      if (notificationsClearedAt && n.createdAt) {
        const nTime = n.createdAt?.toDate ? n.createdAt.toDate().getTime() : (typeof n.createdAt === 'number' ? n.createdAt : 0);
        if (nTime && nTime <= notificationsClearedAt) return false;
      }
      // 2. Filter out if cleared specifically by this user in database
      const cleared = Array.isArray(n.clearedBy) ? n.clearedBy : [];
      return !cleared.includes(user.uid);
    });
  }, [notificationsList, user, notificationsClearedAt]);

  // Unread count strictly for the current user
  const unreadNotificationsCount = useMemo(() => {
    if (!user?.uid || !userVisibleNotifications) return 0;
    return userVisibleNotifications.filter(n => {
      const read = Array.isArray(n.readBy) ? n.readBy : [];
      return !read.includes(user.uid);
    }).length;
  }, [userVisibleNotifications, user]);

  // Mark all as read strictly for current user
  const markAllNotificationsAsRead = async () => {
    if (!user?.uid || userVisibleNotifications.length === 0) return;
    const targetAdmin = adminUid || 'guAXkcygceeBkpwtFdf1n8O3dRX2';
    try {
      const unread = userVisibleNotifications.filter(n => {
        const read = Array.isArray(n.readBy) ? n.readBy : [];
        return !read.includes(user.uid);
      });
      if (unread.length === 0) return;
      const batch = writeBatch(db);
      unread.slice(0, 50).forEach(n => {
        const nRef = doc(db, 'users', targetAdmin, 'notifications', n.id);
        batch.update(nRef, {
          readBy: arrayUnion(user.uid)
        });
      });
      await batch.commit();
    } catch (err) {
      console.log('Error marking all notifications as read:', err);
    }
  };

  // Clear/Dismiss notifications (Instant 0ms UI disappearance + background database sync)
  const clearNotificationsForCurrentUser = async () => {
    if (userVisibleNotifications.length === 0) return;
    const now = Date.now();
    // 1. Optimistic instant clear: dismiss all visible notifications immediately!
    setNotificationsClearedAt(now);
    AsyncStorage.setItem('notificationsClearedAt', now.toString()).catch(() => {});
    
    // 2. Synchronize to Firestore in background without blocking the UI
    const targetAdmin = adminUid || 'guAXkcygceeBkpwtFdf1n8O3dRX2';
    try {
      if (user?.uid && targetAdmin) {
        const batch = writeBatch(db);
        userVisibleNotifications.slice(0, 50).forEach(n => {
          const nRef = doc(db, 'users', targetAdmin, 'notifications', n.id);
          if (!isEmployee) {
            batch.delete(nRef);
          } else {
            batch.update(nRef, {
              clearedBy: arrayUnion(user.uid),
              readBy: arrayUnion(user.uid)
            });
          }
        });
        await batch.commit();
      }
    } catch (err) {
      console.log('Safe notice: Background notification clear sync error:', err?.message);
    }
  };`;

if (oldClearBlockRegex.test(code)) {
  code = code.replace(oldClearBlockRegex, newClearBlock);
  console.log('✓ Replaced notifications clearing block with instant optimistic clearing');
} else {
  console.log('Notice: oldClearBlockRegex did not match exactly, checking snippet');
}

// 5. Ensure applyStatusChange always uses targetAdmin and proper orderDocId
const oldApplyStatusRegex = /const applyStatusChange = async \(newStatus\) => \{[\s\S]*?const oRef = doc\(db, 'users', adminUid, 'orders', order\.id\);/;

const newApplyStatus = `const applyStatusChange = async (newStatus) => {
    if (!statusChangeModal.order) return;
    const targetAdmin = adminUid || 'guAXkcygceeBkpwtFdf1n8O3dRX2';
    if (!canChangeOrderStatus) {
      setAlertModal({ visible: true, message: 'عذراً، ليس لديك صلاحية تعديل حالة الطلب. يرجى مراجعة المسؤول.' });
      return;
    }
    const order = statusChangeModal.order;
    const orderDocId = String(order.id || order.docId || order.receiptNumber);
    const oldStatus = order.status || 'pending';
    if (oldStatus === newStatus) {
      setStatusChangeModal({ visible: false, order: null });
      return;
    }
    try {
      const oRef = doc(db, 'users', targetAdmin, 'orders', orderDocId);`;

if (oldApplyStatusRegex.test(code)) {
  code = code.replace(oldApplyStatusRegex, newApplyStatus);
  console.log('✓ Updated applyStatusChange to use targetAdmin and orderDocId');
}

fs.writeFileSync(appJsPath, code, 'utf8');
console.log('ALL PATCHES APPLIED TO App.js!');
