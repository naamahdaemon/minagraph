// === fcm-init.js ===
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.4.0/firebase-app.js";
import { onMessage, getMessaging, getToken } from "https://www.gstatic.com/firebasejs/10.4.0/firebase-messaging.js";

const firebaseConfig = {
  apiKey: "AIzaSyDHO1ADBXCoEDheIbti99TZ2dTaDhNVkbE",
  authDomain: "paymentlink-ab03d.firebaseapp.com",
  projectId: "paymentlink-ab03d",
  storageBucket: "paymentlink-ab03d.firebasestorage.app",
  messagingSenderId: "648184826463",
  appId: "1:648184826463:web:2edefbe49f127e48dae9ea"
};

const app = initializeApp(firebaseConfig);
const messaging = getMessaging(app);

const androidRegistration = /^#android-push(?:=|%3D)([0-9a-f-]{36})$/i.exec(window.location.hash);
if (androidRegistration) {
  const [, installationId] = androidRegistration;
  history.replaceState(history.state, "", window.location.pathname + window.location.search);
  const link = document.createElement("a");
  link.textContent = "Enable Android notifications";
  link.className = "android-notification-activation";
  const query = new URLSearchParams({ installationId, userId: getOrCreateUserId() });
  link.href = `intent://push-registration?${query}#Intent;scheme=minagraph;package=com.minagraph.app;end`;
  link.addEventListener("click", () => {
    // Let Chrome follow the Android intent before removing the one-time link.
    window.setTimeout(() => link.remove(), 0);
  }, { once: true });
  document.getElementById("notification-button")?.after(link);
}

// Enregistrement du SW et récupération du token FCM
if ('serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('/service-worker.js', { scope: '/' })
    .then(async registration => {
      console.log('[FCM] SW registered:', registration);
      console.log('[FCM] Notification.permission:', Notification.permission);

      try {
	    const token = await getToken(messaging, {
	      vapidKey: 'BBrIqZPF9RHcrGpk78BQKmut_tL8p058HCLyHy2Ayg_ToRvAiewihSACqmerldGeDfzKgH7Uis5r0wcc0Rui23I',
	      serviceWorkerRegistration: registration
	    });
        console.log('[FCM] Token:', token);
	    const userId = getOrCreateUserId();
	    await fetch('https://akirion.com:4665/api/store-fcm-token', {
	      method: 'POST',
	      headers: {
	        'Content-Type': 'application/json',
	        'x-api-key': '0e74cb18-74fa-458e-8adb-f3a8096c0678'
	      },
	      body: JSON.stringify({ userId, fcmToken: token })
	    });
      } catch (e) {
        console.error('[FCM] getToken() failed:', e);
        // inspect whether there's an existing subscription
        const sub = await registration.pushManager.getSubscription();
        console.log('[FCM] existing PushSubscription:', sub);
      }
    })
    .catch(err => console.error('[FCM] SW registration failed:', err));
}

// ID utilisateur persistant
function getOrCreateUserId() {
  let id = localStorage.getItem("mge_user_id");
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem("mge_user_id", id);
  }
  return id;
}

onMessage(messaging, (payload) => {
  const d = payload.data || {};
  const message_id = d.message_id || `auto-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const data = {
    ...d,
    title: d.title,
    body: d.body,
    icon: "/icons/icon-192.png",
    message_id
  };

  // ✅ Show toast
  showToastNotification(data.title, data.body);

  // ❌ Skip duplicate system notif - only Service Worker should show it in background
  
  // ✅ Save in DB
  saveNotificationToStorage(data)
    .then(updateNotificationBadge)
    .catch(console.error);

  // Let the graph opt into a rate-limited live refresh without coupling the
  // Firebase module to the graph implementation.
  window.dispatchEvent(new CustomEvent("minagraph-push-received", { detail: data }));
});
