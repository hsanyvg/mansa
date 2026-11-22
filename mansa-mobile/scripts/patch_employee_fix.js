const fs = require('fs');
const path = require('path');

const appJsPath = path.join(__dirname, '..', 'App.js');
let content = fs.readFileSync(appJsPath, 'utf8');

// 1. Update handleLogout & onAuthStateChanged
const oldAuthBlockRegex = /const handleLogout = async \(\) => \{[\s\S]*?return \(\) => unsubscribe\(\);\s*\}, \[\]\);/;

const newAuthBlock = `const handleLogout = async () => {
    if (isEmployee && adminUid && user) {
      try {
        const sysUserRef = doc(db, 'users', adminUid, 'system_users', user.uid);
        await updateDoc(sysUserRef, { isOnline: false, lastActive: serverTimestamp() });
      } catch(e){}
    }
    try {
      await AsyncStorage.multiRemove([
        'cachedIsEmployee',
        'cachedSystemUserName',
        'cachedAdminUid',
        'cachedEmployeeId'
      ]);
    } catch(e){}
    setAdminUid(null);
    setIsEmployee(false);
    setLoggedInEmployeeId('');
    setLoggedInSystemUserName('');
    setUserPermissions({});
    await signOut(auth);
  };

  // Listen for Auth changes with instant employee cache & protection against admin leak
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (usr) => {
      if (usr) {
        try {
          const mappingRef = doc(db, 'employee_mappings', usr.uid);
          const mappingSnap = await getDoc(mappingRef);
          if (mappingSnap.exists()) {
             const data = mappingSnap.data();
             setAdminUid(data.adminUid);
             setSelectedEmployeeId(data.employeeId);
             setLoggedInEmployeeId(data.employeeId);
             setIsEmployee(true);
             if (data.name) setLoggedInSystemUserName(data.name);
             setUserPermissions(data.permissions || {});

             // Persist to AsyncStorage immediately so startup never flickers to 'المدير'
             try {
               await AsyncStorage.multiSet([
                 ['cachedIsEmployee', 'true'],
                 ['cachedSystemUserName', data.name || ''],
                 ['cachedAdminUid', data.adminUid || ''],
                 ['cachedEmployeeId', data.employeeId || '']
               ]);
             } catch(e){}

             // Realtime listener on mapping permissions
             onSnapshot(mappingRef, (snap) => {
               if (snap.exists() && snap.data()?.permissions) {
                 setUserPermissions(snap.data().permissions);
               }
             });
             
             try {
                const sysUserRef = doc(db, 'users', data.adminUid, 'system_users', usr.uid);
                onSnapshot(sysUserRef, (snap) => {
                  if (snap.exists()) {
                    const sData = snap.data();
                    if (sData.name) {
                      setLoggedInSystemUserName(sData.name);
                      AsyncStorage.setItem('cachedSystemUserName', sData.name).catch(()=>{});
                    }
                    if (sData.permissions) {
                      setUserPermissions(prev => ({ ...prev, ...sData.permissions }));
                    }
                  }
                });
                await updateDoc(sysUserRef, { isOnline: true, lastActive: serverTimestamp() });
             } catch(e){}
             
          } else {
             // Not in mapping document -> check if cached as employee before assuming admin
             const cachedIsEmp = await AsyncStorage.getItem('cachedIsEmployee');
             if (cachedIsEmp === 'true') {
               const [cAdmin, cName, cEmpId] = await Promise.all([
                 AsyncStorage.getItem('cachedAdminUid'),
                 AsyncStorage.getItem('cachedSystemUserName'),
                 AsyncStorage.getItem('cachedEmployeeId')
               ]);
               if (cAdmin) setAdminUid(cAdmin);
               if (cName) setLoggedInSystemUserName(cName);
               if (cEmpId) {
                 setSelectedEmployeeId(cEmpId);
                 setLoggedInEmployeeId(cEmpId);
               }
               setIsEmployee(true);
             } else {
               setAdminUid(usr.uid);
               setIsEmployee(false);
               setUserPermissions({ canChangeOrderStatus: true, canDeleteOrders: true });
             }
          }
        } catch(err) {
           console.log("Error checking mapping", err);
           try {
             const cachedIsEmp = await AsyncStorage.getItem('cachedIsEmployee');
             if (cachedIsEmp === 'true') {
               const [cAdmin, cName, cEmpId] = await Promise.all([
                 AsyncStorage.getItem('cachedAdminUid'),
                 AsyncStorage.getItem('cachedSystemUserName'),
                 AsyncStorage.getItem('cachedEmployeeId')
               ]);
               if (cAdmin) setAdminUid(cAdmin);
               if (cName) setLoggedInSystemUserName(cName);
               if (cEmpId) {
                 setSelectedEmployeeId(cEmpId);
                 setLoggedInEmployeeId(cEmpId);
               }
               setIsEmployee(true);
             } else {
               setAdminUid(usr.uid);
               setIsEmployee(false);
             }
           } catch(e) {
             setAdminUid(usr.uid);
             setIsEmployee(false);
           }
        }
      } else {
        setAdminUid(null);
        setIsEmployee(false);
        setLoggedInEmployeeId('');
        setLoggedInSystemUserName('');
      }
      setUser(usr);
      setAuthLoading(false);
    });
    return () => unsubscribe();
  }, []);`;

if (!oldAuthBlockRegex.test(content)) {
  console.error("Could not match oldAuthBlockRegex!");
  process.exit(1);
}

content = content.replace(oldAuthBlockRegex, newAuthBlock);

// 2. Update initial mount load to restore cached session immediately
const oldLoadEmployeeRegex = /\/\/ Load Saved Employee\s*useEffect\(\(\) => \{\s*const loadEmployee = async \(\) => \{[\s\S]*?loadEmployee\(\);\s*\}, \[\]\);/;

const newLoadEmployee = `// Load Saved Employee & Auth Session Cache (Zero flicker on startup)
  useEffect(() => {
    const loadCachedSession = async () => {
      try {
        const [saved, cachedIsEmp, cachedName, cachedAdmin] = await Promise.all([
          AsyncStorage.getItem('selectedEmployeeId'),
          AsyncStorage.getItem('cachedIsEmployee'),
          AsyncStorage.getItem('cachedSystemUserName'),
          AsyncStorage.getItem('cachedAdminUid')
        ]);
        if (saved) setSelectedEmployeeId(saved);
        if (cachedIsEmp === 'true') {
          setIsEmployee(true);
          if (cachedName) setLoggedInSystemUserName(cachedName);
          if (cachedAdmin) setAdminUid(cachedAdmin);
          if (saved) setLoggedInEmployeeId(saved);
        }
      } catch (err) {
        console.log("AsyncStorage error:", err);
      }
    };
    loadCachedSession();
  }, []);`;

if (!oldLoadEmployeeRegex.test(content)) {
  console.error("Could not match oldLoadEmployeeRegex!");
  process.exit(1);
}

content = content.replace(oldLoadEmployeeRegex, newLoadEmployee);

fs.writeFileSync(appJsPath, content, 'utf8');
console.log("SUCCESSFULLY PATCHED App.js!");
