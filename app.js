(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const cfg = window.APP_CONFIG || {};
  const configured = Boolean(cfg.supabaseUrl && cfg.supabaseAnonKey && window.supabase);
  const db = configured ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey) : null;

  let me = null;
  let myProfile = null;
  let owner = null;
  let ownerOnline = false;
  let posts = [];
  let currentConversation = null;
  let chatChannel = null;
  let presenceChannel = null;
  let heartbeat = null;
  let selectedPublicFile = null;
  let authMode = "login";
  const signedUrlCache = new Map();
  const profileCache = new Map();
  let unreadDm = 0;
  const onlineIds = new Set();
  let reactions = [];
  const PRESET_REACTIONS = ["😵‍💫", "🐽", "❤️"];
  const PICKER_EMOJIS = ["😍","🔥","😂","🥵","👏","😮","🤤","💋","🍑","👀","😈","💯"];
  let unreadGroup = 0;

  const toast = (text) => {
    const el = $("toast");
    el.textContent = text;
    el.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => el.classList.remove("show"), 3200);
  };
  const esc = (value = "") => String(value).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
  const relTime = (iso) => {
    if (!iso) return "";
    const diff = Date.now() - new Date(iso).getTime();
    const minutes = Math.round(diff / 60000);
    if (minutes < 1) return "الآن";
    if (minutes < 60) return `قبل ${minutes} دقيقة`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `قبل ${hours} ساعة`;
    const days = Math.round(hours / 24);
    if (days < 30) return `قبل ${days} يوم`;
    return new Intl.DateTimeFormat("ar", { dateStyle: "medium" }).format(new Date(iso));
  };
  const clock = (iso) => new Intl.DateTimeFormat("ar", { hour: "numeric", minute: "2-digit" }).format(new Date(iso));
  const guestName = (id) => `Guest #${String(id || "").replace(/-/g, "").slice(0, 4).toUpperCase()}`;
  const publicUrl = (path) => /^https?:\/\//.test(path || "")
    ? path
    : db.storage.from("public-posts").getPublicUrl(path).data.publicUrl;

  async function uploadPublicImage(blob, name) {
    const form = new FormData();
    form.append("reqtype", "fileupload");
    form.append("fileToUpload", blob, name);
    const response = await fetch(`${cfg.supabaseUrl}/functions/v1/upload-public`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.supabaseAnonKey}`,
        apikey: cfg.supabaseAnonKey
      },
      body: form
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.url || !data?.thumb) {
      throw new Error("تعذر رفع الصورة");
    }
    return data;
  }

  function setAvatar(el, profile, fallback = "O") {
    if (profile?.avatar_url) {
      el.innerHTML = `<img src="${esc(profile.avatar_url)}" alt="">`;
    } else {
      el.textContent = (profile?.display_name || fallback).trim().slice(0, 1).toUpperCase() || fallback;
    }
  }

  function renderOwner() {
    if (owner) {
      $("ownerName").textContent = owner.display_name || "Ooi";
      setAvatar($("ownerAvatar"), owner, "O");
    }
    $("ownerDot").classList.toggle("online", ownerOnline);
    $("ownerPresence").classList.toggle("online", ownerOnline);
    $("ownerStatus").textContent = ownerOnline
      ? "متصل الآن"
      : owner?.last_seen
        ? `آخر ظهور ${relTime(owner.last_seen)}`
        : configured ? "غير متصل" : "بانتظار ربط Supabase";
  }

  const isPermanent = () => Boolean(me && !me.is_anonymous);

  const RESERVED_USERNAMES = new Set(["admin","administrator","support","owner","kttatsa","dmca","login","signup","account","photos","chats","home","api","www","root","system","moderator","mod","help","about","terms","privacy","guest","user","users","profile","settings","official"]);
  const USERNAME_RE = /^[a-z0-9](?:[a-z0-9._]{1,22}[a-z0-9])?$/;
  function usernameError(raw) {
    const value = (raw || "").trim().toLowerCase().replace(/^@/, "");
    if (value.length < 3) return "الـ username لازم يكون 3 أحرف أو أرقام على الأقل";
    if (value.length > 24) return "الـ username أقصاه 24 حرفًا";
    if (!USERNAME_RE.test(value)) return "حروف إنجليزية وأرقام ونقطة وشرطة سفلية فقط، وبدون بداية أو نهاية بنقطة أو شرطة";
    if (/[._]{2}/.test(value)) return "ما يصير نقطتين أو شرطتين ورا بعض";
    if (RESERVED_USERNAMES.has(value.replace(/[._0-9]/g, "")) || RESERVED_USERNAMES.has(value)) return "هذا الاسم محجوز للموقع";
    return "";
  }
  const cleanUsername = (raw) => (raw || "").trim().toLowerCase().replace(/^@/, "");

  let accountPhotosToken = 0;
  async function loadAccountPhotos() {
    if (!db || !me || !isPermanent()) return;
    const token = ++accountPhotosToken;
    const grid = $("accountGrid");
    if (!grid.children.length) grid.innerHTML = `<p class="grid-empty">جارٍ تحميل صورك…</p>`;
    const { data, error } = await db.from("posts").select("id,image_path")
      .eq("author_id", me.id).eq("status", "visible")
      .order("created_at", { ascending: false }).limit(60);
    if (token !== accountPhotosToken) return;
    if (error) { grid.innerHTML = `<p class="grid-empty">تعذر تحميل صورك، حدّث الصفحة</p>`; return; }
    const mine = data || [];
    $("accountPhotosCount").textContent = mine.length ? `(${mine.length})` : "";
    grid.innerHTML = mine.map((post) =>
      `<img loading="lazy" decoding="async" src="${esc(publicUrl(post.image_path))}" data-full="${esc(publicUrl(post.image_path))}" alt="صورتي المنشورة">`).join("")
      || `<p class="grid-empty">ما نشرت صور بعد<br>انشر أول صورة من قسم الصور وتظهر هنا</p>`;
  }

  function renderAccount() {
    const isOwner = Boolean(myProfile?.is_owner);
    const permanent = isPermanent();
    if (permanent) {
      setAvatar($("accountAvatar"), myProfile, "O");
      const cover = $("accountCover");
      cover.querySelector("img")?.remove();
      if (myProfile?.cover_url) {
        const img = document.createElement("img");
        img.src = myProfile.cover_url;
        img.alt = "";
        cover.prepend(img);
      }
      $("accountCoverHint").classList.toggle("hidden", Boolean(myProfile?.cover_url));
      $("accountName").innerHTML = isOwner
        ? `<span class="owner-name">${esc(myProfile?.display_name || "حسابك")}</span><span class="owner-badge">Owner</span>`
        : esc(myProfile?.display_name || "حسابك");
      $("accountHandle").textContent = myProfile?.username ? `@${myProfile.username}` : "بدون اسم مستخدم بعد";
      $("accountSub").textContent = isOwner ? "صاحب الموقع • متصل الآن" : "مسجل دخولك";
      if ($("page-account").classList.contains("active")) loadAccountPhotos();
    }
    $("adminToggleBtn").classList.toggle("hidden", !isOwner);
    if (!isOwner) $("adminPanel").classList.add("hidden");
    $("loginCard").classList.toggle("hidden", permanent);
    $("ownerSettings").classList.toggle("hidden", !permanent);
    $("loginTitle").textContent = permanent
      ? (isOwner ? "حسابك • صاحب الموقع" : "حسابك")
      : (authMode === "signup" ? "إنشاء حساب" : "تسجيل الدخول");
    if (permanent) {
      $("displayNameInput").value = myProfile?.display_name || "";
      $("usernameInput").value = myProfile?.username || "";
      $("usernameStatus").textContent = myProfile?.username
        ? `رابط ملفك: kttatsa.pages.dev/@${myProfile.username}`
        : "اسمك الفريد من 3 إلى 24 حرفًا أو رقمًا، ويصير رابط ملفك.";
      $("usernameStatus").className = "username-status" + (myProfile?.username ? " ok" : "");
      $("saveUsernameBtn").textContent = myProfile?.username ? "تغيير الـ username" : "حجز الـ username";
    }
  }

  function setAuthMode(mode) {
    authMode = mode;
    $("loginTab").classList.toggle("active", mode === "login");
    $("signupTab").classList.toggle("active", mode === "signup");
    $("nameInput").classList.toggle("hidden", mode !== "signup");
    $("signupUsernameWrap").classList.toggle("hidden", mode !== "signup");
    $("signupUsernameStatus").classList.toggle("hidden", mode !== "signup");
    $("passwordInput").autocomplete = mode === "signup" ? "new-password" : "current-password";
    $("loginBtn").textContent = mode === "signup" ? "إنشاء الحساب" : "تسجيل الدخول";
    $("authNote").textContent = mode === "signup"
      ? "اسمك بيظهر على صورك بدل Guest. وتقدر تكمل كـ Guest بدون حساب."
      : "أي شخص يقدر يسوي حساب. وتقدر تكمل كـ Guest بدون حساب.";
    renderAccount();
  }

  const ICONS = {
    trash: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6.5 7l1 13h9l1-13M10 11v6M14 11v6"/></svg>',
    flag: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M5 21V4"/><path d="M5 4h13l-2.5 4L18 12H5"/></svg>',
    ban: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M5.5 5.5l13 13"/></svg>'
  };

  function postCard(post) {
    const author = post.author || {};
    const anonymous = Boolean(post.is_anonymous);
    const name = anonymous && !post.is_mine && !myProfile?.is_owner ? "مجهول" : (author.display_name || guestName(post.author_id));
    const mine = Boolean(post.is_mine) || (me && post.author_id === me.id);
    const canModerate = myProfile?.is_owner;
    return `<article class="post" data-post="${post.id}">
      <img class="main" loading="lazy" decoding="async" src="${esc(publicUrl(post.image_path))}" data-full="${esc(publicUrl(post.image_path))}" alt="صورة منشورة">
      <div class="post-meta">
        ${anonymous && !mine && !canModerate ? `<span class="anon-author">
          <span class="post-avatar">؟</span>
          <span class="who"><b>مجهول</b><span>${relTime(post.created_at)}</span></span>
        </span>` : `<button class="author-link" data-author="${post.author_id}" type="button" aria-label="فتح صفحة ${esc(name)}">
          <span class="post-avatar${author.is_owner ? " owner-ring" : ""}">${author.avatar_url ? `<img src="${esc(author.avatar_url)}" alt="">` : esc(name.slice(0, 1).toUpperCase())}</span>
          <span class="who"><b>${author.is_owner ? `<span class="owner-name">${esc(name)}</span><span class="owner-badge">Owner</span>` : esc(name)}${anonymous ? ' <span class="owner-badge">مجهول للجميع</span>' : ""}</b><span>${author.username ? `<span class="handle">@${esc(author.username)}</span> • ` : ""}${relTime(post.created_at)}</span></span>
        </button>`}
        ${canModerate && !mine ? `<button class="icon-btn danger" data-block="${post.author_id}" title="حظر الناشر" aria-label="حظر الناشر">${ICONS.ban}</button>` : ""}
        ${mine || canModerate ? `<button class="icon-btn danger" data-delete-mine="${post.id}" title="حذف الصورة" aria-label="حذف الصورة">${ICONS.trash}</button>` : ""}
        ${!mine ? `<button class="icon-btn" data-report="${post.id}" title="إبلاغ" aria-label="إبلاغ">${ICONS.flag}</button>` : ""}
      </div>
      ${post.caption ? `<div class="caption">${esc(post.caption)}</div>` : ""}
      ${reactionsHtml(post.id)}
    </article>`;
  }

  function reactionsHtml(postId) {
    const mine = new Set(reactions.filter((r) => r.post_id === postId && r.user_id === me?.id).map((r) => r.emoji));
    const counts = new Map();
    for (const r of reactions) {
      if (r.post_id === postId) counts.set(r.emoji, (counts.get(r.emoji) || 0) + 1);
    }
    const emojis = [...PRESET_REACTIONS, ...[...counts.keys()].filter((e) => !PRESET_REACTIONS.includes(e))];
    const chips = emojis.map((emoji) => {
      const count = counts.get(emoji) || 0;
      return `<button class="reaction-chip${mine.has(emoji) ? " mine" : ""}" data-react="${postId}" data-emoji="${esc(emoji)}" type="button">${esc(emoji)}${count ? `<b>${count}</b>` : ""}</button>`;
    }).join("");
    const picker = PICKER_EMOJIS.map((emoji) =>
      `<button data-react="${postId}" data-emoji="${emoji}" type="button">${emoji}</button>`).join("");
    return `<div class="reactions">${chips}<button class="reaction-chip add" data-picker="${postId}" type="button" aria-label="إضافة تفاعل">+</button></div>
      <div class="emoji-picker" id="picker-${postId}">${picker}
        <div class="custom-emoji">
          <input id="custom-${postId}" maxlength="16" placeholder="حط أي إيموجي ثاني هنا">
          <button data-custom="${postId}" type="button">أضف</button>
        </div>
      </div>`;
  }

  async function toggleReaction(postId, emoji) {
    if (!requireReady() || !emoji) return;
    const existing = reactions.find((r) => r.post_id === postId && r.user_id === me.id && r.emoji === emoji);
    if (existing) {
      reactions = reactions.filter((r) => r !== existing);
      renderFeed();
      const { error } = await db.from("reactions").delete()
        .eq("post_id", postId).eq("user_id", me.id).eq("emoji", emoji);
      if (error) { toast("تعذر إلغاء التفاعل"); loadFeed(); }
    } else {
      reactions = [...reactions, { post_id: postId, user_id: me.id, emoji }];
      renderFeed();
      const { error } = await db.from("reactions")
        .insert({ post_id: postId, user_id: me.id, emoji });
      if (error) { toast("تعذر إضافة التفاعل"); loadFeed(); }
    }
  }

  function renderFeed() {
    $("feed").innerHTML = posts.length
      ? posts.map(postCard).join("")
      : `<div class="empty">${configured ? "لا توجد صور بعد.<br>كن أول من ينشر صورة." : "الواجهة جاهزة.<br>بعد ربط Supabase بتظهر هنا الصور العامة فورًا."}</div>`;
  }

  async function loadOwner() {
    if (!db) return renderOwner();
    const { data } = await db.from("profiles").select("*").eq("is_owner", true).limit(1).maybeSingle();
    owner = data || null;
    renderOwner();
  }

  async function loadFeed() {
    if (!db) return renderFeed();
    const { data, error } = await db
      .from("posts_feed")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(30);
    if (error) {
      console.error(error);
      $("feed").innerHTML = `<div class="empty">تعذر تحميل الصور حاليًا.</div>`;
      return;
    }
    posts = (data || []).map((post) => ({ ...post, author: {
      display_name: post.author_display_name, avatar_url: post.author_avatar_url,
      is_owner: post.author_is_owner, username: post.author_username
    } }));
    if (posts.length) {
      const { data: reactionData } = await db.from("reactions")
        .select("post_id,user_id,emoji")
        .in("post_id", posts.map((post) => post.id));
      reactions = reactionData || [];
    } else reactions = [];
    renderFeed();
  }

  async function ensureProfile() {
    if (!me) return;
    let { data } = await db.from("profiles").select("*").eq("id", me.id).maybeSingle();
    const metaName = me.user_metadata?.display_name?.trim();
    const metaUsername = me.user_metadata?.username?.trim().toLowerCase();
    if (!data) {
      const insert = { id: me.id, display_name: metaName || guestName(me.id), is_guest: Boolean(me.is_anonymous) };
      const result = await db.from("profiles").insert(insert).select("*").single();
      if (result.error) console.error(result.error);
      data = result.data || insert;
    } else if (metaName && (!data.display_name || data.display_name === "Guest" || data.display_name.startsWith("Guest #"))) {
      const result = await db.from("profiles").update({ display_name: metaName })
        .eq("id", me.id).select("*").single();
      if (!result.error && result.data) data = result.data;
    }
    if (data && metaUsername && !data.username && !me.is_anonymous) {
      const result = await db.from("profiles").update({ username: metaUsername })
        .eq("id", me.id).select("*").single();
      if (!result.error && result.data) data = result.data;
    }
    if (data && data.is_guest !== Boolean(me.is_anonymous)) {
      const result = await db.from("profiles").update({ is_guest: Boolean(me.is_anonymous) })
        .eq("id", me.id).select("*").single();
      if (!result.error && result.data) data = result.data;
    }
    myProfile = data;
    renderAccount();
    if (myProfile?.is_owner) {
      owner = myProfile;
      renderOwner();
      startOwnerPresence();
      refreshInboxBadge();
    }
  }

  async function initAuth() {
    if (!db) {
      $("setupBox").classList.add("show");
      renderOwner();
      renderFeed();
      return;
    }
    for (let attempt = 0; attempt < 2 && !me; attempt++) {
      try {
        let { data: { session } } = await db.auth.getSession();
        if (!session) {
          const result = await db.auth.signInAnonymously();
          if (result.error) throw result.error;
          session = result.data.session;
        }
        me = session?.user || null;
      } catch (error) {
        console.warn("auth attempt failed", error);
        await new Promise((resolve) => setTimeout(resolve, 800));
      }
    }
    // Load what we can; a single failed request must not alarm the visitor.
    await Promise.allSettled([loadOwner(), loadFeed()]);
    if (me) {
      try { await ensureProfile(); } catch (error) { console.warn(error); }
      try { subscribeRealtime(); } catch (error) { console.warn(error); }
      try { subscribePresence(); } catch (error) { console.warn(error); }
      refreshInboxBadge();
    }
  }

  function subscribeRealtime() {
    db.channel("public-feed")
      .on("postgres_changes", { event: "*", schema: "public", table: "posts" }, async () => loadFeed())
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "profiles" }, async (payload) => {
        if (payload.new.is_owner) { owner = payload.new; renderOwner(); }
      })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, async (payload) => {
        if (payload.new.sender_id !== me.id) {
          const { data: conv } = await db.from("conversations").select("id")
            .eq("id", payload.new.conversation_id)
            .or(`guest_id.eq.${me.id},owner_id.eq.${me.id}`).maybeSingle();
          if (!conv) return;
          refreshInboxBadge();
          if (currentConversation?.id !== payload.new.conversation_id) {
            const sender = await profileOf(payload.new.sender_id);
            notify(`رسالة خاصة جديدة من ${sender?.display_name || "عضو"}`,
              payload.new.kind === "image" ? "أرسل لك صورة خاصة" : (payload.new.body || ""));
            if ($("page-chats").classList.contains("active")) loadPrivate();
          }
        }
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "reactions" }, async () => {
        if ($("page-photos").classList.contains("active")
            && !document.querySelector(".emoji-picker.show")) loadFeed();
      })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "group_messages" }, async (payload) => {
        const viewingGroup = $("page-chats").classList.contains("active")
          && !$("groupPanel").classList.contains("hidden");
        if (viewingGroup) {
          markGroupSeen();
          loadGroup();
        } else if (payload.new.sender_id !== me.id) {
          const sender = await profileOf(payload.new.sender_id);
          notify(`رسالة جديدة في الدردشة الجماعية من ${sender?.display_name || "عضو"}`,
            payload.new.kind === "image" ? "أرسل صورة للجميع" : (payload.new.body || ""));
          refreshInboxBadge();
        }
      })
      .subscribe();
  }

  function subscribePresence() {
    presenceChannel = db.channel("owner-presence");
    presenceChannel
      .on("presence", { event: "sync" }, () => {
        const state = presenceChannel.presenceState();
        const items = Object.values(state).flat();
        ownerOnline = items.some((item) => item.role === "owner");
        onlineIds.clear();
        for (const item of items) if (item.user_id) onlineIds.add(item.user_id);
        renderOwner();
        if ($("page-chats").classList.contains("active")
            && !$("privatePanel").classList.contains("hidden")) loadPrivate();
      })
      .subscribe(async (status) => {
        if (status === "SUBSCRIBED" && me) {
          await presenceChannel.track({
            user_id: me.id,
            role: myProfile?.is_owner ? "owner" : "member",
            online_at: new Date().toISOString()
          });
        }
      });
  }

  async function touchLastSeen() {
    if (!db || !myProfile?.is_owner) return;
    const now = new Date().toISOString();
    owner = { ...owner, last_seen: now };
    await db.from("profiles").update({ last_seen: now }).eq("id", me.id);
  }

  function startOwnerPresence() {
    if (!presenceChannel) subscribePresence();
    else presenceChannel.track({ user_id: me.id, role: "owner", online_at: new Date().toISOString() }).catch(() => {});
    touchLastSeen();
    clearInterval(heartbeat);
    heartbeat = setInterval(touchLastSeen, 30000);
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") touchLastSeen();
  });
  window.addEventListener("pagehide", () => { touchLastSeen(); });

  async function compressImage(file, maxSide, quality = 0.82) {
    if (!file.type.startsWith("image/")) throw new Error("اختر ملف صورة");
    if (file.size > 20 * 1024 * 1024) throw new Error("الصورة أكبر من 20MB");
    let bitmap;
    try { bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }); }
    catch { bitmap = await createImageBitmap(file); }
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", quality));
    if (!blob) throw new Error("تعذر تجهيز الصورة");
    return blob;
  }

  function requireReady() {
    if (!configured) { toast("باقي ربط Supabase أولًا"); return false; }
    if (!me) { toast("جارٍ تجهيز حساب Guest… جرّب بعد لحظة"); return false; }
    if (myProfile?.is_blocked) { toast("هذا الحساب محظور من النشر والمراسلة"); return false; }
    return true;
  }

  async function publishPublic() {
    if (!selectedPublicFile || !requireReady()) return;
    const btn = $("confirmPublish");
    btn.disabled = true;
    btn.textContent = "جارٍ النشر…";
    try {
      const original = selectedPublicFile;
      if (!original.type.startsWith("image/")) throw new Error("اختر ملف صورة");
      const id = crypto.randomUUID();
      const extByType = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif" };
      const ext = extByType[original.type] || (original.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
      // Secondary thumbnail only; the grid and viewer show the original file.
      const thumb = await compressImage(original, 1080, 0.86).catch(() => null);
      let imagePath;
      let thumbPath;
      let compressedFallback = false;
      const tryUpload = async (blob, name, contentType) => {
        try {
          const uploaded = await uploadPublicImage(blob, name);
          return { imagePath: uploaded.url, thumbPath: uploaded.thumb };
        } catch (uploadError) {
          console.warn(uploadError);
          const path = `${me.id}/${name}`;
          const result = await db.storage.from("public-posts").upload(path, blob, { contentType });
          if (result.error) throw result.error;
          let thumbResultPath = path;
          if (thumb) {
            thumbResultPath = `${me.id}/${id}-thumb.webp`;
            const thumbResult = await db.storage.from("public-posts").upload(thumbResultPath, thumb, { contentType: "image/webp" });
            if (thumbResult.error) thumbResultPath = path;
          }
          return { imagePath: path, thumbPath: thumbResultPath };
        }
      };
      try {
        // Original bytes, unchanged: no resize, no recompression.
        ({ imagePath, thumbPath } = await tryUpload(original, `${id}.${ext}`, original.type || "image/jpeg"));
      } catch (originalError) {
        // Both hosts rejected the original (size/format limit): last resort only.
        console.warn(originalError);
        const main = await compressImage(original, 1920, 0.9);
        ({ imagePath, thumbPath } = await tryUpload(main, `${id}.webp`, "image/webp"));
        compressedFallback = true;
      }
      const result = await db.from("posts").insert({
        author_id: me.id,
        image_path: imagePath,
        thumb_path: thumbPath,
        caption: $("captionInput").value.trim() || null,
        is_anonymous: $("anonPublish").checked
      });
      if (result.error) throw result.error;
      closeSheet("publishSheet");
      $("captionInput").value = "";
      $("anonPublish").checked = false;
      $("anonPublishMain").checked = false;
      selectedPublicFile = null;
      toast(compressedFallback
        ? "نُشرت الصورة، لكن حجمها الأصلي أكبر من حد الرفع فنُشرت بجودة عالية مضغوطة"
        : "نُشرت الصورة بجودتها الأصلية");
      await loadFeed();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (error) {
      console.error(error);
      toast(error.message || "تعذر نشر الصورة");
    } finally {
      btn.disabled = false;
      btn.textContent = "نشر الآن";
    }
  }

  async function ensureConversationWith(otherId) {
    if (!requireReady() || !otherId || otherId === me.id) return null;
    let { data } = await db.from("conversations").select("*")
      .or(`and(guest_id.eq.${me.id},owner_id.eq.${otherId}),and(guest_id.eq.${otherId},owner_id.eq.${me.id})`)
      .limit(1).maybeSingle();
    if (!data) {
      const result = await db.from("conversations")
        .insert({ guest_id: me.id, owner_id: otherId }).select("*").single();
      if (result.error) {
        // Another tap/device may have created it first: fetch and reuse it.
        const retry = await db.from("conversations").select("*")
          .or(`and(guest_id.eq.${me.id},owner_id.eq.${otherId}),and(guest_id.eq.${otherId},owner_id.eq.${me.id})`)
          .limit(1).maybeSingle();
        if (!retry.data) throw new Error("تعذر فتح المحادثة، حاول مرة ثانية");
        data = retry.data;
      } else data = result.data;
    }
    return data;
  }

  async function ensureConversation() {
    if (!requireReady()) return null;
    if (myProfile?.is_owner) { showPage("chats"); setChatTab("private"); return null; }
    if (!owner) { await loadOwner(); }
    if (!owner) { toast("حساب المالك غير مضبوط بعد"); return null; }
    return ensureConversationWith(owner.id);
  }

  async function openDmWith(profile) {
    try {
      if (!profile?.id || profile.id === me?.id) return;
      const conversation = await ensureConversationWith(profile.id);
      if (conversation) openChat(conversation, profile);
    } catch (error) { toast(error.message || "تعذر فتح المحادثة"); }
  }

  async function sendPrivateImage(file) {
    try {
      const conversation = currentConversation || await ensureConversation();
      if (!conversation) return;
      if (!currentConversation) openChat(conversation, owner);
      toast("جارٍ إرسال الصورة الخاصة…");
      const blob = await compressImage(file, 1920, 0.86);
      const path = `${conversation.id}/${me.id}/${crypto.randomUUID()}.webp`;
      let result = await db.storage.from("private-chat").upload(path, blob, { contentType: "image/webp" });
      if (result.error) throw result.error;
      result = await db.from("messages").insert({
        conversation_id: conversation.id,
        sender_id: me.id,
        kind: "image",
        image_path: path
      });
      if (result.error) throw result.error;
      toast("أُرسلت الصورة الخاصة");
      await loadMessages();
    } catch (error) {
      console.error(error);
      toast(error.message || "تعذر إرسال الصورة");
    }
  }

  async function signedUrl(path) {
    if (signedUrlCache.has(path)) return signedUrlCache.get(path);
    const { data, error } = await db.storage.from("private-chat").createSignedUrl(path, 3600);
    if (error) throw error;
    signedUrlCache.set(path, data.signedUrl);
    return data.signedUrl;
  }

  async function renderMessages(messages) {
    const box = $("messages");
    box.innerHTML = messages.length ? "" : `<div class="empty">ابدأ المحادثة برسالة أو صورة خاصة.</div>`;
    for (const message of messages) {
      const div = document.createElement("div");
      div.className = `msg${message.sender_id === me.id ? " me" : ""}`;
      if (message.kind === "image" && message.image_path) {
        const img = document.createElement("img");
        img.alt = "صورة خاصة";
        img.loading = "lazy";
        signedUrl(message.image_path).then((url) => { img.src = url; }).catch(() => { img.alt = "تعذر تحميل الصورة"; });
        div.appendChild(img);
      } else {
        div.append(document.createTextNode(message.body || ""));
      }
      if (myProfile?.is_owner) {
        const actions = document.createElement("div");
        actions.className = "gmsg-actions";
        const del = document.createElement("button");
        del.type = "button"; del.textContent = "حذف الرسالة";
        del.onclick = async () => {
          if (!armConfirm(del, "اضغط مرة ثانية للحذف")) return;
          const { error } = await db.from("group_messages").delete().eq("id", message.id);
          toast(error ? "تعذر حذف الرسالة" : "حُذفت الرسالة");
          if (!error) loadGroup();
        };
        actions.appendChild(del);
        if (!mine && !sender.is_owner) {
          const ban = document.createElement("button");
          ban.type = "button"; ban.textContent = "حظر المرسل";
          ban.onclick = async () => {
            if (!armConfirm(ban, "اضغط مرة ثانية للحظر")) return;
            const { error } = await db.from("profiles").update({ is_blocked: true }).eq("id", message.sender_id);
            if (!error) await db.from("posts").update({ status: "hidden" }).eq("author_id", message.sender_id);
            toast(error ? "تعذر الحظر" : "تم حظر المرسل وإخفاء صوره");
            if (!error) loadFeed();
          };
          actions.appendChild(ban);
        }
        bubble.appendChild(actions);
      }
      const time = document.createElement("time");
      time.textContent = `${clock(message.created_at)}${message.sender_id === me.id && message.read_at ? " • تمت القراءة" : ""}`;
      div.appendChild(time);
      box.appendChild(div);
    }
    box.scrollTop = box.scrollHeight;
  }

  async function loadMessages() {
    if (!currentConversation) return;
    const { data, error } = await db.from("messages")
      .select("*").eq("conversation_id", currentConversation.id)
      .order("created_at", { ascending: true }).limit(300);
    if (error) { console.error(error); toast("تعذر تحميل المحادثة"); return; }
    await renderMessages(data || []);
    await db.from("messages").update({ read_at: new Date().toISOString() })
      .eq("conversation_id", currentConversation.id).neq("sender_id", me.id).is("read_at", null);
    refreshInboxBadge();
  }

  function openChat(conversation, otherProfile = null) {
    currentConversation = conversation;
    const otherId = conversation.guest_id === me.id ? conversation.owner_id : conversation.guest_id;
    const other = otherProfile || (owner && otherId === owner.id ? owner : null);
    const otherName = other?.display_name || guestName(otherId);
    $("chatName").innerHTML = other?.is_owner
      ? `<span class="owner-name">${esc(otherName)}</span> <span class="owner-badge">Owner</span>`
      : esc(otherName);
    $("chatStatus").textContent = other?.is_owner && ownerOnline
      ? "متصل الآن"
      : other?.last_seen ? `آخر ظهور ${relTime(other.last_seen)}` : "محادثة خاصة";
    setAvatar($("chatAvatar"), other, otherName.slice(0, 1).toUpperCase());
    $("chatView").classList.add("show");
    document.body.style.overflow = "hidden";
    if (chatChannel) db.removeChannel(chatChannel);
    chatChannel = db.channel(`chat-${conversation.id}`)
      .on("postgres_changes", {
        event: "*", schema: "public", table: "messages",
        filter: `conversation_id=eq.${conversation.id}`
      }, loadMessages)
      .subscribe();
    loadMessages();
  }

  function closeChat() {
    $("chatView").classList.remove("show");
    document.body.style.overflow = "";
    currentConversation = null;
    if (chatChannel) db.removeChannel(chatChannel);
    chatChannel = null;
    loadPrivate();
    refreshInboxBadge();
  }

  async function openMyChat() {
    try {
      const conversation = await ensureConversation();
      if (conversation) openChat(conversation);
    } catch (error) { toast(error.message || "تعذر فتح المحادثة"); }
  }

  async function profileOf(id) {
    if (profileCache.has(id)) return profileCache.get(id);
    const { data } = await db.from("profiles")
      .select("id,display_name,avatar_url,is_owner,last_seen").eq("id", id).maybeSingle();
    if (data) profileCache.set(id, data);
    return data;
  }

  function markGroupSeen() {
    localStorage.setItem("ooi-group-seen-at", new Date().toISOString());
    unreadGroup = 0;
    paintBadges();
  }

  function paintBadges() {
    const total = unreadDm + unreadGroup;
    $("inboxBadge").textContent = total;
    $("inboxBadge").classList.toggle("hidden", !total);
    $("privateBadge").textContent = unreadDm;
    $("privateBadge").classList.toggle("hidden", !unreadDm);
    $("groupBadge").textContent = unreadGroup;
    $("groupBadge").classList.toggle("hidden", !unreadGroup);
    document.querySelector('[data-page="chats"]').classList.toggle("has-unread", total > 0);
    document.title = total ? `(${total}) رسائل جديدة — kttatsa` : "kttatsa - مشهورات";
  }

  function notify(title, body) {
    toast(title);
    try { navigator.vibrate?.([120, 60, 120]); } catch {}
    if ("Notification" in window && Notification.permission === "granted" && document.hidden) {
      try { new Notification(title, { body: body || "", tag: "ooi-chat" }); } catch {}
    }
  }

  async function refreshInboxBadge() {
    if (!db || !me) return;
    try {
      const seenAt = localStorage.getItem("ooi-group-seen-at");
      if (!seenAt) localStorage.setItem("ooi-group-seen-at", new Date().toISOString());
      const { data: myConvs } = await db.from("conversations").select("id")
        .or(`guest_id.eq.${me.id},owner_id.eq.${me.id}`);
      const myConvIds = (myConvs || []).map((c) => c.id);
      const [dm, group] = await Promise.all([
        myConvIds.length
          ? db.from("messages").select("id", { count: "exact", head: true })
            .in("conversation_id", myConvIds)
            .neq("sender_id", me.id).is("read_at", null)
          : Promise.resolve({ count: 0 }),
        db.from("group_messages").select("id", { count: "exact", head: true })
          .neq("sender_id", me.id)
          .gt("created_at", seenAt || new Date().toISOString())
      ]);
      unreadDm = dm.count || 0;
      unreadGroup = group.count || 0;
      paintBadges();
    } catch (error) { console.warn(error); }
  }

  function personRow(profile, subtitle, onclick) {
    const btn = document.createElement("button");
    btn.className = "conversation";
    const name = profile?.display_name || guestName(profile?.id || "");
    btn.innerHTML = `<span class="post-avatar${profile?.is_owner ? " owner-ring" : ""}">${profile?.avatar_url ? `<img src="${esc(profile.avatar_url)}" alt="">` : esc(name.slice(0, 1).toUpperCase())}${onlineIds.has(profile?.id) ? `<span class="online-dot"></span>` : ""}</span><span class="grow"><b>${profile?.is_owner ? `<span class="owner-name">${esc(name)}</span> <span class="owner-badge">Owner</span>` : esc(name)}</b><span>${esc(subtitle || "")}</span></span>`;
    btn.onclick = onclick;
    return btn;
  }

  async function loadPrivate() {
    if (!db || !me) return;
    const [convResult, peopleResult, unreadResult] = await Promise.all([
      db.from("conversations").select("*")
        .or(`guest_id.eq.${me.id},owner_id.eq.${me.id}`)
        .order("updated_at", { ascending: false }).limit(100),
      db.from("profiles").select("id,display_name,avatar_url,is_owner,is_blocked,is_guest,last_seen,username")
        .neq("id", me.id).order("is_owner", { ascending: false })
        .order("last_seen", { ascending: false, nullsFirst: false }).limit(100),
      db.from("messages").select("conversation_id")
        .neq("sender_id", me.id).is("read_at", null).limit(500)
    ]);
    const unreadByConv = new Map();
    for (const row of unreadResult.data || []) {
      unreadByConv.set(row.conversation_id, (unreadByConv.get(row.conversation_id) || 0) + 1);
    }
    // is_guest comes from the account type itself; a real registered user
    // may also be named "مستخدم" or "Guest" and must stay listed.
    const isGuest = (person) => Boolean(person.is_guest);
    const people = (peopleResult.data || [])
      .filter((person) => !person.is_blocked)
      .filter((person) => !isGuest(person) || onlineIds.has(person.id))
      .sort((a, b) => (onlineIds.has(b.id) - onlineIds.has(a.id))
        || (b.is_owner - a.is_owner));
    const byId = new Map(people.map((person) => [person.id, person]));
    if (owner && owner.id !== me.id && !byId.has(owner.id)) byId.set(owner.id, owner);

    const list = $("conversationList");
    list.innerHTML = convResult.data?.length ? "" : `<p class="muted">لا توجد محادثات خاصة بعد. اضغط صورة أي عضو في الصور أو الأعضاء وابدأ معه.</p>`;
    for (const conversation of convResult.data || []) {
      const otherId = conversation.guest_id === me.id ? conversation.owner_id : conversation.guest_id;
      const other = byId.get(otherId) || { id: otherId, display_name: guestName(otherId) };
      const unread = unreadByConv.get(conversation.id) || 0;
      const row = personRow(other,
        unread ? `${unread} رسالة جديدة • ${relTime(conversation.last_message_at || conversation.updated_at || conversation.created_at)}`
          : relTime(conversation.last_message_at || conversation.updated_at || conversation.created_at),
        () => openChat(conversation, other));
      if (unread) {
        row.classList.add("unread");
        const badge = document.createElement("span");
        badge.className = "badge unread-count";
        badge.textContent = unread;
        row.appendChild(badge);
      }
      list.appendChild(row);
    }

  }

  async function loadGroup() {
    if (!db) return;
    const { data, error } = await db.from("group_messages")
      .select("*,sender:profiles!group_messages_sender_id_fkey(id,display_name,avatar_url,is_owner,username)")
      .order("created_at", { ascending: false }).limit(100);
    const box = $("groupMessages");
    if (error) {
      console.error(error);
      box.innerHTML = `<div class="empty">تعذر تحميل الدردشة الجماعية حاليًا.</div>`;
      return;
    }
    const messages = (data || []).reverse();
    box.innerHTML = messages.length ? "" : `<div class="empty">لا توجد رسائل بعد.<br>ابدأ الدردشة مع الجميع.</div>`;
    for (const message of messages) {
      const sender = message.sender || { id: message.sender_id };
      const name = sender.display_name || guestName(message.sender_id);
      const mine = message.sender_id === me?.id;
      const row = document.createElement("div");
      row.className = `gmsg${mine ? " me" : ""}`;
      const avatar = document.createElement("span");
      avatar.className = `post-avatar${sender.is_owner ? " owner-ring" : ""}`;
      avatar.innerHTML = sender.avatar_url ? `<img src="${esc(sender.avatar_url)}" alt="">` : esc(name.slice(0, 1).toUpperCase());
      { avatar.style.cursor = "pointer"; avatar.onclick = () => openProfile(sender); }
      const bubble = document.createElement("div");
      bubble.className = "bubble";
      const senderEl = document.createElement("span");
      senderEl.className = "sender";
      senderEl.innerHTML = sender.is_owner
        ? `<span class="owner-name">${esc(name)}</span> <span class="owner-badge">Owner</span>`
        : esc(name);
      senderEl.onclick = () => openProfile(sender);
      bubble.appendChild(senderEl);
      if (message.kind === "image" && message.image_path) {
        const img = document.createElement("img");
        img.src = publicUrl(message.image_path);
        img.alt = "صورة في الدردشة";
        img.loading = "lazy";
        img.onclick = () => openViewer(img.src);
        bubble.appendChild(img);
      } else {
        bubble.append(document.createTextNode(message.body || ""));
      }
      if (myProfile?.is_owner) {
        const actions = document.createElement("div");
        actions.className = "gmsg-actions";
        const del = document.createElement("button");
        del.type = "button"; del.textContent = "حذف الرسالة";
        del.onclick = async () => {
          if (!armConfirm(del, "اضغط مرة ثانية للحذف")) return;
          const { error } = await db.from("group_messages").delete().eq("id", message.id);
          toast(error ? "تعذر حذف الرسالة" : "حُذفت الرسالة");
          if (!error) loadGroup();
        };
        actions.appendChild(del);
        if (!mine && !sender.is_owner) {
          const ban = document.createElement("button");
          ban.type = "button"; ban.textContent = "حظر المرسل";
          ban.onclick = async () => {
            if (!armConfirm(ban, "اضغط مرة ثانية للحظر")) return;
            const { error } = await db.from("profiles").update({ is_blocked: true }).eq("id", message.sender_id);
            if (!error) await db.from("posts").update({ status: "hidden" }).eq("author_id", message.sender_id);
            toast(error ? "تعذر الحظر" : "تم حظر المرسل وإخفاء صوره");
            if (!error) loadFeed();
          };
          actions.appendChild(ban);
        }
        bubble.appendChild(actions);
      }
      const time = document.createElement("time");
      time.textContent = clock(message.created_at);
      bubble.appendChild(time);
      row.append(avatar, bubble);
      box.appendChild(row);
    }
    box.scrollTop = box.scrollHeight;
  }

  async function sendGroupImage(file) {
    if (!requireReady()) return;
    try {
      toast("جارٍ إرسال الصورة للجميع…");
      const blob = await compressImage(file, 1600, 0.84);
      let imagePath;
      try {
        imagePath = (await uploadPublicImage(blob, `${crypto.randomUUID()}.webp`)).url;
      } catch (uploadError) {
        console.warn(uploadError);
        imagePath = `${me.id}/group-${crypto.randomUUID()}.webp`;
        const uploaded = await db.storage.from("public-posts").upload(imagePath, blob, { contentType: "image/webp" });
        if (uploaded.error) throw uploaded.error;
      }
      const { error } = await db.from("group_messages").insert({
        sender_id: me.id, kind: "image", image_path: imagePath
      });
      if (error) throw error;
      toast("أُرسلت الصورة للجميع");
      loadGroup();
    } catch (error) {
      console.error(error);
      toast(error.message || "تعذر إرسال الصورة");
    }
  }

  function setChatTab(tab) {
    $("groupTab").classList.toggle("active", tab === "group");
    $("privateTab").classList.toggle("active", tab === "private");
    $("groupPanel").classList.toggle("hidden", tab !== "group");
    $("privatePanel").classList.toggle("hidden", tab !== "private");
    if (tab === "group") { markGroupSeen(); loadGroup(); } else loadPrivate();
  }

  function openSheet(id) { $(id).classList.add("show"); }
  function closeSheet(id) { $(id).classList.remove("show"); }
  document.querySelectorAll("[data-close]").forEach((btn) => btn.onclick = () => closeSheet(btn.dataset.close));
  document.querySelectorAll(".sheet").forEach((sheet) => sheet.addEventListener("click", (event) => {
    if (event.target === sheet) sheet.classList.remove("show");
  }));

  async function loadMembers() {
    const grid = $("membersGrid");
    if (!db) return;
    const ids = [...onlineIds];
    $("membersCount").textContent = ids.length
      ? `${ids.length} متصل الآن` : "المتصلين الآن";
    if (!ids.length) {
      grid.innerHTML = `<div class="empty">لا أحد متصل الآن</div>`;
      return;
    }
    const { data } = await db.from("profiles")
      .select("id,display_name,avatar_url,is_owner,username,is_guest,last_seen,cover_url")
      .in("id", ids);
    const people = (data || []).sort((a, b) =>
      Number(b.is_owner) - Number(a.is_owner) || Number(a.is_guest) - Number(b.is_guest));
    grid.innerHTML = "";
    for (const person of people) {
      const name = person.display_name || guestName(person.id);
      const card = document.createElement("button");
      card.className = "member-card";
      card.type = "button";
      card.innerHTML = `<span class="post-avatar${person.is_owner ? " owner-ring" : ""}">${person.avatar_url ? `<img src="${esc(person.avatar_url)}" alt="">` : esc(name.slice(0, 1).toUpperCase())}<span class="online-dot"></span></span>
        <b>${person.is_owner ? `<span class="owner-name">${esc(name)}</span>` : esc(name)}</b>
        ${person.username ? `<span class="handle">@${esc(person.username)}</span>` : ""}
        <span class="online-label">متصل الآن</span>`;
      card.onclick = () => openProfile(person);
      grid.appendChild(card);
    }
  }

  function showPage(name) {
    document.querySelectorAll(".page").forEach((page) => page.classList.toggle("active", page.id === `page-${name}`));
    document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.page === name));
    window.scrollTo({ top: 0 });
    if (name === "chats") {
      if (!$("groupPanel").classList.contains("hidden")) markGroupSeen();
      loadGroup(); loadPrivate(); refreshInboxBadge();
    }
    if (name === "photos") loadFeed();
    if (name === "members") loadMembers();
    if (name === "account") renderAccount();
  }
  document.querySelectorAll(".nav-item").forEach((item) => item.onclick = () => {
    if (location.pathname !== "/") history.pushState({}, "", "/");
    showPage(item.dataset.page);
  });

  // One-time 18+ gate per browser.
  if (!localStorage.getItem("ooi-age-ok-v1")) $("ageGate").classList.add("show");
  $("ageAgree").onclick = () => {
    localStorage.setItem("ooi-age-ok-v1", "1");
    $("ageGate").classList.remove("show");
  };
  $("ageLeave").onclick = () => {
    document.querySelector(".gate-card").innerHTML = "<h2>هذا الموقع للبالغين فقط</h2><p class='lead'>لا يمكنك الدخول إذا كان عمرك أقل من 18 سنة.</p>";
  };

  const choosePublic = () => { if (requireReady()) $("publicFile").click(); };
  const choosePrivate = () => {
    if (!requireReady()) return;
    if (myProfile?.is_owner) { showPage("chats"); setChatTab("private"); return; }
    $("privateFile").click();
  };
  $("publicBtn").onclick = choosePublic;
  $("refreshFeedBtn").onclick = async () => {
    const btn = $("refreshFeedBtn");
    btn.disabled = true;
    btn.classList.add("spin");
    await loadFeed();
    btn.disabled = false;
    btn.classList.remove("spin");
    toast("تحدّثت الصور");
  };
  $("privateBtn").onclick = choosePrivate;
  $("publicFile").onchange = (event) => {
    selectedPublicFile = event.target.files[0] || null;
    event.target.value = "";
    if (!selectedPublicFile) return;
    $("publishPreview").src = URL.createObjectURL(selectedPublicFile);
    $("publishPreview").classList.add("show");
    openSheet("publishSheet");
  };
  $("privateFile").onchange = (event) => {
    const file = event.target.files[0];
    event.target.value = "";
    if (file) sendPrivateImage(file);
  };
  $("confirmPublish").onclick = publishPublic;
  $("anonPublishMain").onchange = (event) => { $("anonPublish").checked = event.target.checked; };
  $("anonPublish").onchange = (event) => { $("anonPublishMain").checked = event.target.checked; };
  $("rulesBtn").onclick = () => $("rulesSheet").classList.add("show");
  $("rulesClose").onclick = () => $("rulesSheet").classList.remove("show");
  $("rulesSheet").addEventListener("click", (event) => {
    if (event.target === $("rulesSheet")) $("rulesSheet").classList.remove("show");
  });
  $("groupTab").onclick = () => setChatTab("group");
  $("privateTab").onclick = () => setChatTab("private");
  $("groupImageBtn").onclick = () => { if (requireReady()) $("groupFile").click(); };
  $("groupFile").onchange = (event) => {
    const file = event.target.files[0];
    event.target.value = "";
    if (file) sendGroupImage(file);
  };
  $("groupComposer").onsubmit = async (event) => {
    event.preventDefault();
    if (!requireReady()) return;
    const body = $("groupInput").value.trim();
    if (!body) return;
    $("groupInput").value = "";
    const { error } = await db.from("group_messages").insert({
      sender_id: me.id, kind: "text", body
    });
    if (error) { toast(error.message || "تعذر الإرسال"); $("groupInput").value = body; }
    else loadGroup();
  };
  $("closeChat").onclick = closeChat;
  $("chatImageBtn").onclick = () => $("chatFile").click();
  $("chatFile").onchange = (event) => {
    const file = event.target.files[0];
    event.target.value = "";
    if (file) sendPrivateImage(file);
  };
  $("composer").onsubmit = async (event) => {
    event.preventDefault();
    const body = $("messageInput").value.trim();
    if (!body || !currentConversation) return;
    $("messageInput").value = "";
    const { error } = await db.from("messages").insert({
      conversation_id: currentConversation.id, sender_id: me.id, kind: "text", body
    });
    if (error) { toast(error.message || "تعذر الإرسال"); $("messageInput").value = body; }
    else loadMessages();
  };


  let adminMembersCache = [];
  let adminMemberFilter = "registered";
  async function loadAdmin() {
    if (!db || !myProfile?.is_owner) return;
    const count = (table, build) => {
      let q = db.from(table).select("id", { count: "exact", head: true });
      if (build) q = build(q);
      return q;
    };
    const [registered, guests, blocked, postsCount, groupCount, reportsCount, reports, members] = await Promise.all([
      count("profiles", (q) => q.eq("is_guest", false)),
      count("profiles", (q) => q.eq("is_guest", true)),
      count("profiles", (q) => q.eq("is_blocked", true)),
      count("posts", (q) => q.eq("status", "visible")),
      count("group_messages"),
      count("reports"),
      db.from("reports").select("id,created_at,reason,post:posts(id,image_path,caption,author_id,created_at,author:profiles!posts_author_id_fkey(display_name,username)),reporter:profiles!reports_reporter_id_fkey(display_name,username)")
        .order("created_at", { ascending: false }).limit(50),
      db.from("profiles").select("id,display_name,username,avatar_url,is_owner,is_blocked,is_guest,last_seen,created_at")
        .order("is_owner", { ascending: false }).order("is_guest").order("last_seen", { ascending: false, nullsFirst: false }).limit(200)
    ]);
    const stats = [
      [registered.count ?? "—", "حساب مسجل"], [guests.count ?? "—", "هوية Guest"],
      [postsCount.count ?? "—", "صورة ظاهرة"], [groupCount.count ?? "—", "رسالة في الشات العام"],
      [reportsCount.count ?? "—", "بلاغ"], [blocked.count ?? "—", "محظور"]
    ];
    $("adminStats").innerHTML = stats.map(([n, label]) =>
      `<div class="admin-stat"><b>${esc(n)}</b><span>${label}</span></div>`).join("");
    const box = $("adminReports");
    if (reports.error) box.innerHTML = `<p class="muted">تعذر تحميل البلاغات.</p>`;
    else if (!reports.data?.length) box.innerHTML = `<p class="muted">لا توجد بلاغات. 🎉</p>`;
    else {
      box.innerHTML = "";
      for (const report of reports.data) {
        const row = document.createElement("div"); row.className = "admin-row";
        const reporter = report.reporter?.display_name || "عضو";
        const reporterHandle = report.reporter?.username ? ` @${report.reporter.username}` : "";
        const author = report.post?.author?.display_name || "عضو";
        const authorHandle = report.post?.author?.username ? ` @${report.post.author.username}` : "";
        row.innerHTML = `${report.post?.image_path ? `<img class="thumb" src="${esc(publicUrl(report.post.image_path))}" alt="الصورة المبلغ عنها" style="cursor:zoom-in">` : ""}
          <span class="grow"><b>🚩 بلّغ: ${esc(reporter)}${esc(reporterHandle)}</b>
          <small>على صورة: ${esc(author)}${esc(authorHandle)}</small>
          <small>وصف الصورة: ${esc(report.post?.caption || "بدون وصف")}</small>
          ${report.reason ? `<small>سبب البلاغ: ${esc(report.reason)}</small>` : ""}
          <small>وقت البلاغ: ${relTime(report.created_at)}${report.post?.created_at ? ` • نُشرت الصورة ${relTime(report.post.created_at)}` : ""}</small></span>
          <span class="admin-actions"></span>`;
        const thumb = row.querySelector("img.thumb");
        if (thumb) thumb.onclick = () => openViewer(thumb.src);
        const actions = row.querySelector(".admin-actions");
        if (report.post?.id) {
          const del = document.createElement("button");
          del.className = "admin-mini danger"; del.type = "button"; del.textContent = "حذف الصورة";
          del.onclick = async () => {
            if (!armConfirm(del, "تأكيد الحذف؟")) return;
            const { error } = await db.from("posts").delete().eq("id", report.post.id);
            toast(error ? "تعذر حذف الصورة" : "حُذفت الصورة والبلاغ");
            if (!error) { loadAdmin(); loadFeed(); }
          };
          actions.appendChild(del);
        }
        const dismiss = document.createElement("button");
        dismiss.className = "admin-mini"; dismiss.type = "button"; dismiss.textContent = "تجاهل البلاغ";
        dismiss.onclick = async () => {
          const { error } = await db.from("reports").delete().eq("id", report.id);
          toast(error ? "تعذر تجاهل البلاغ، صلاحية الحذف غير مفعلة بعد" : "تم تجاهل البلاغ");
          if (!error) loadAdmin();
        };
        actions.appendChild(dismiss);
        box.appendChild(row);
      }
    }
    adminMembersCache = members.data || [];
    renderAdminMembers();
  }

  function renderAdminMembers() {
    const box = $("adminMembers");
    const term = ($("adminSearch").value || "").trim().toLowerCase().replace(/^@/, "");
    const byFilter = adminMembersCache.filter((person) =>
      adminMemberFilter === "all" ? true
      : adminMemberFilter === "registered" ? !person.is_guest
      : adminMemberFilter === "guest" ? person.is_guest
      : person.is_blocked);
    const list = byFilter.filter((person) => !term
      || (person.display_name || "").toLowerCase().includes(term)
      || (person.username || "").toLowerCase().includes(term)).slice(0, 200);
    if (!list.length) { box.innerHTML = `<p class="muted">لا نتائج.</p>`; return; }
    box.innerHTML = `<p class="muted">عرض ${list.length} من ${byFilter.length}</p>`;
    for (const person of list) {
      const name = person.display_name || guestName(person.id);
      const row = document.createElement("div"); row.className = "admin-row";
      row.innerHTML = `<span class="post-avatar admin-person${person.is_owner ? " owner-ring" : ""}" title="فتح صفحة حسابه">${person.avatar_url ? `<img src="${esc(person.avatar_url)}" alt="">` : esc(name.slice(0, 1).toUpperCase())}</span>
        <span class="grow admin-person" title="فتح صفحة حسابه"><b>${esc(name)}${person.is_owner ? ' <span class="owner-badge">Owner</span>' : ""}</b>
        <small>${person.username ? "@" + esc(person.username) + " • " : ""}${person.is_guest ? "Guest" : "مسجل"}${person.is_blocked ? " • محظور" : ""}${onlineIds.has(person.id) ? " • متصل الآن" : person.last_seen ? " • آخر ظهور " + relTime(person.last_seen) : ""}${person.created_at ? " • انضم " + relTime(person.created_at) : ""}</small></span>
        <span class="admin-actions"></span>`;
      row.querySelectorAll(".admin-person").forEach((el) => el.onclick = () => openProfile(person));
      const actions = row.querySelector(".admin-actions");
      if (!person.is_owner) {
        const ban = document.createElement("button");
        ban.className = "admin-mini" + (person.is_blocked ? "" : " danger"); ban.type = "button";
        ban.textContent = person.is_blocked ? "رفع الحظر" : "حظر";
        ban.onclick = async () => {
          if (!person.is_blocked && !armConfirm(ban, "تأكيد الحظر؟")) return;
          const { error } = await db.from("profiles").update({ is_blocked: !person.is_blocked }).eq("id", person.id);
          if (!error && !person.is_blocked) await db.from("posts").update({ status: "hidden" }).eq("author_id", person.id);
          toast(error ? "تعذر تنفيذ الحظر" : person.is_blocked ? "رُفع الحظر" : "تم الحظر وإخفاء صوره");
          if (!error) { loadAdmin(); loadFeed(); }
        };
        actions.appendChild(ban);
        const purge = document.createElement("button");
        purge.className = "admin-mini danger"; purge.type = "button"; purge.textContent = "حذف رسائله العامة";
        purge.onclick = async () => {
          if (!armConfirm(purge, "تأكيد حذف رسائله؟")) return;
          const { error } = await db.from("group_messages").delete().eq("sender_id", person.id);
          toast(error ? "تعذر حذف رسائله" : "حُذفت رسائله من الشات العام");
          if (!error) { loadAdmin(); loadGroup(); }
        };
        actions.appendChild(purge);
      }
      box.appendChild(row);
    }
  }

  // Two-tap confirmation inside the page (native confirm dialogs are unreliable
  // in some mobile/automation browsers): first tap arms the button, second runs it.
  function armConfirm(btn, label) {
    if (!btn) return true;
    if (btn.dataset.armed === "1") { delete btn.dataset.armed; return true; }
    const original = btn.innerHTML;
    btn.dataset.armed = "1";
    btn.classList.add("armed");
    btn.textContent = label;
    setTimeout(() => { if (btn.dataset.armed === "1") { delete btn.dataset.armed; btn.classList.remove("armed"); btn.innerHTML = original; } }, 5000);
    return false;
  }

  function openViewer(src) {
    if (!src) return;
    $("viewerImg").src = src;
    $("viewer").classList.add("show");
    document.body.style.overflow = "hidden";
  }
  function closeViewer() {
    $("viewer").classList.remove("show");
    $("viewerImg").removeAttribute("src");
    document.body.style.overflow = "";
  }
  $("viewer").addEventListener("click", closeViewer);
  $("messages").addEventListener("click", (event) => {
    const img = event.target.closest("img");
    if (img) openViewer(img.src);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeViewer();
  });

  $("feed").addEventListener("click", async (event) => {
    const img = event.target.closest("img.main");
    if (img) openViewer(img.dataset.full);
    const btn = event.target.closest("button");
    if (btn?.dataset?.author) {
      const post = posts.find((item) => item.author_id === btn.dataset.author);
      if (post) {
        openProfile({ id: post.author_id, ...(post.author || {}) });
      }
      return;
    }
    if (btn?.dataset?.react) { toggleReaction(btn.dataset.react, btn.dataset.emoji); return; }
    if (btn?.dataset?.picker) {
      $(`picker-${btn.dataset.picker}`)?.classList.toggle("show");
      return;
    }
    if (btn?.dataset?.custom) {
      const input = $(`custom-${btn.dataset.custom}`);
      // Keep a single emoji grapheme cluster (flags/ZWJ sequences included).
      const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
      const first = [...segmenter.segment(input?.value.trim() || "")][0]?.segment || "";
      if (first) toggleReaction(btn.dataset.custom, first);
      else toast("اكتب إيموجي أولًا");
      return;
    }
    const blockId = btn?.dataset?.block;
    const reportId = btn?.dataset?.report;
    const deleteId = btn?.dataset?.deleteMine;
    if (blockId && armConfirm(btn, "اضغط مرة ثانية للحظر")) {
      await db.from("profiles").update({ is_blocked: true }).eq("id", blockId);
      await db.from("posts").update({ status: "hidden" }).eq("author_id", blockId);
      toast("تم حظر الناشر");
      loadFeed();
    }
    if (reportId) {
      const { error } = await db.from("reports").insert({ post_id: reportId, reporter_id: me.id });
      toast(error ? "تعذر إرسال البلاغ" : "وصل البلاغ لصاحب الموقع");
    }
    if (deleteId && armConfirm(btn, "اضغط مرة ثانية للحذف")) {
      const { error } = await db.from("posts").delete().eq("id", deleteId);
      toast(error ? "تعذر الحذف" : "حُذفت الصورة");
      loadFeed();
    }
  });

  $("adminToggleBtn").onclick = () => {
    const panel = $("adminPanel");
    panel.classList.toggle("hidden");
    if (!panel.classList.contains("hidden")) loadAdmin();
  };
  $("adminRefreshBtn").onclick = loadAdmin;
  $("adminSearch").oninput = renderAdminMembers;
  document.querySelectorAll("[data-admin-filter]").forEach((btn) => btn.onclick = () => {
    adminMemberFilter = btn.dataset.adminFilter;
    document.querySelectorAll("[data-admin-filter]").forEach((b) => b.classList.toggle("active", b === btn));
    renderAdminMembers();
  });
  $("adminClearGroupBtn").onclick = async (event) => {
    if (!armConfirm(event.currentTarget, "اضغط مرة ثانية لحذف كل الرسائل")) return;
    const { error } = await db.from("group_messages").delete().neq("id", "00000000-0000-0000-0000-000000000000");
    toast(error ? "تعذر حذف رسائل الشات العام" : "حُذفت كل رسائل الشات العام");
    if (!error) { loadAdmin(); loadGroup(); }
  };
  $("loginTab").onclick = () => setAuthMode("login");
  $("signupTab").onclick = () => setAuthMode("signup");
  $("loginBtn").onclick = async () => {
    const email = $("emailInput").value.trim();
    const password = $("passwordInput").value;
    if (!email || !password) return toast("اكتب الإيميل وكلمة المرور");
    $("loginBtn").disabled = true;
    try {
      if (authMode === "signup") {
        const name = $("nameInput").value.trim();
        if (!name) return toast("اكتب الاسم اللي بيظهر على صورك");
        const signupUsername = cleanUsername($("signupUsernameInput").value);
        const usernameProblem = usernameError(signupUsername);
        if (usernameProblem) return toast(usernameProblem);
        const { data: takenRows } = await db.from("profiles").select("id")
          .ilike("username", signupUsername).limit(1);
        if ((takenRows || []).length) return toast("اسم المستخدم مأخوذ، اختر اسمًا ثانيًا");
        if (password.length < 6) return toast("كلمة المرور 6 أحرف على الأقل");
        let converted = false;
        // Try converting the current Guest identity so its posts/chat stay theirs.
        if (me?.is_anonymous) {
          const upd = await db.auth.updateUser({ email, password, data: { display_name: name, username: signupUsername } });
          if (!upd.error && upd.data.user && !upd.data.user.is_anonymous) {
            me = upd.data.user;
            converted = true;
          }
        }
        if (!converted) {
          const { data, error } = await db.auth.signUp({
            email, password,
            options: { data: { display_name: name, username: signupUsername }, emailRedirectTo: location.origin + location.pathname }
          });
          if (error) return toast(error.message || "تعذر إنشاء الحساب");
          if (!data.session) return toast("تم إنشاء الحساب، أكّد إيميلك من الرسالة اللي وصلتك ثم سجّل دخولك");
          me = data.user;
        }
      } else {
        const { data, error } = await db.auth.signInWithPassword({ email, password });
        if (error) return toast("بيانات الدخول غير صحيحة");
        me = data.user;
      }
      await ensureProfile();
      await loadOwner();
      renderAccount();
      showPage("home");
      toast(myProfile?.is_owner
        ? "مرحبًا، أنت متصل الآن كصاحب الموقع"
        : `مرحبًا ${myProfile?.display_name || ""}`);
      loadFeed();
    } finally {
      $("loginBtn").disabled = false;
    }
  };
  $("logoutBtn").onclick = async () => {
    await touchLastSeen();
    await db.auth.signOut();
    location.reload();
  };
  let signupUsernameTimer = null;
  $("signupUsernameInput").addEventListener("input", () => {
    const value = cleanUsername($("signupUsernameInput").value);
    const status = $("signupUsernameStatus");
    clearTimeout(signupUsernameTimer);
    if (!value) { status.textContent = "اختر اسم مستخدم فريد من 3 أحرف أو أرقام فأكثر."; status.className = "username-status"; return; }
    const error = usernameError(value);
    if (error) { status.textContent = error; status.className = "username-status bad"; return; }
    status.textContent = "جارٍ التحقق من التوفر…"; status.className = "username-status";
    signupUsernameTimer = setTimeout(async () => {
      const { data } = await db.from("profiles").select("id").ilike("username", value).limit(1);
      if (cleanUsername($("signupUsernameInput").value) !== value) return;
      const taken = (data || []).length > 0;
      status.textContent = taken ? `@${value} مأخوذ، جرّب اسمًا ثانيًا` : `@${value} متاح`;
      status.className = "username-status " + (taken ? "bad" : "ok");
    }, 450);
  });
  let usernameCheckTimer = null;
  $("usernameInput").addEventListener("input", () => {
    const value = cleanUsername($("usernameInput").value);
    const status = $("usernameStatus");
    clearTimeout(usernameCheckTimer);
    if (!value) { status.textContent = "اسمك الفريد من 3 إلى 24 حرفًا أو رقمًا، ويصير رابط ملفك."; status.className = "username-status"; return; }
    const error = usernameError(value);
    if (error) { status.textContent = error; status.className = "username-status bad"; return; }
    if (value === myProfile?.username) { status.textContent = "هذا اسمك الحالي"; status.className = "username-status ok"; return; }
    status.textContent = "جارٍ التحقق من التوفر…"; status.className = "username-status";
    usernameCheckTimer = setTimeout(async () => {
      const { data } = await db.from("profiles").select("id").ilike("username", value).limit(1);
      if (cleanUsername($("usernameInput").value) !== value) return;
      const taken = (data || []).some((row) => row.id !== me.id);
      status.textContent = taken ? `@${value} مأخوذ، جرّب اسمًا ثانيًا` : `@${value} متاح`;
      status.className = "username-status " + (taken ? "bad" : "ok");
    }, 450);
  });
  $("saveUsernameBtn").onclick = async () => {
    const value = cleanUsername($("usernameInput").value);
    const error = usernameError(value);
    if (error) return toast(error);
    if (value === myProfile?.username) return toast("هذا اسمك الحالي");
    const { data, error: saveError } = await db.from("profiles")
      .update({ username: value }).eq("id", me.id).select("*").single();
    if (saveError) {
      return toast(/duplicate|unique/i.test(saveError.message || "")
        ? "هذا الاسم انأخذ للتو، جرّب اسمًا ثانيًا" : "تعذر حجز الاسم");
    }
    myProfile = data; renderAccount(); loadFeed();
    toast(`صار اسمك @${value}`);
  };

  let profileTarget = null;
  async function openProfileByUsername(username) {
    if (!db) return;
    const { data: profile } = await db.from("profiles")
      .select("id,display_name,avatar_url,is_owner,username,last_seen,cover_url")
      .ilike("username", username).limit(1).maybeSingle();
    if (!profile) { toast("ما لقينا عضو بهذا الاسم"); showPage("home"); return; }
    openProfile(profile, false);
  }
  async function openProfile(profile, push = true) {
    if (!db || !profile?.id) return;
    if (!profile.username && profile.id !== me?.id) {
      const { data } = await db.from("profiles")
        .select("id,display_name,avatar_url,is_owner,username,last_seen,cover_url").eq("id", profile.id).maybeSingle();
      if (data) profile = data;
    }
    if (profile.id === me?.id && myProfile) profile = myProfile;
    profileTarget = profile;
    if (push && profile.username) history.pushState({ profile: profile.username }, "", `/@${profile.username}`);
    setAvatar($("profilePageAvatar"), profile, "?");
    $("profileCover").innerHTML = profile.cover_url
      ? `<img src="${esc(profile.cover_url)}" alt="">` : "";
    $("profilePageName").innerHTML = profile.is_owner
      ? `<span class="owner-name">${esc(profile.display_name || "عضو")}</span> <span class="owner-badge">Owner</span>`
      : esc(profile.display_name || "عضو");
    $("profilePageHandle").textContent = profile.username ? `@${profile.username}` : "بدون اسم مستخدم بعد";
    $("profilePageStatus").textContent = onlineIds.has(profile.id) ? "متصل الآن"
      : profile.last_seen ? `آخر ظهور ${relTime(profile.last_seen)}` : "";
    const isMine = profile.id === me?.id && isPermanent();
    $("profilePageMessageBtn").classList.toggle("hidden", profile.id === me?.id);
    $("profilePageEditBtn").classList.toggle("hidden", !isMine);
    $("profilePageEditBox").classList.add("hidden");
    if (isMine) {
      $("profilePageNameInput").value = profile.display_name || "";
      $("profilePageUsernameInput").value = profile.username || "";
      $("profilePageUsernameStatus").textContent = "";
    }
    $("profilePageGrid").innerHTML = `<p class="muted">جارٍ تحميل الصور…</p>`;
    showPage("profile");
    const { data: mine } = await db.from("posts").select("id,image_path,thumb_path")
      .eq("author_id", profile.id).eq("status", "visible")
      .order("created_at", { ascending: false }).limit(60);
    if (profileTarget?.id !== profile.id) return;
    $("profilePageGrid").innerHTML = (mine || []).map((post) =>
      `<img loading="lazy" decoding="async" src="${esc(publicUrl(post.image_path))}" data-full="${esc(publicUrl(post.image_path))}" alt="صورة العضو">`).join("")
      || `<p class="muted">ما نشر صور بعد</p>`;
  }
  $("profileBackBtn").onclick = () => {
    if (history.state?.profile) history.back();
    else { history.pushState({}, "", "/"); showPage("home"); }
  };
  $("profilePageGrid").addEventListener("click", (event) => {
    const img = event.target.closest("img[data-full]");
    if (img) openViewer(img.dataset.full);
  });
  $("profilePageEditBtn").onclick = () => $("profilePageEditBox").classList.toggle("hidden");
  $("profilePageAvatarBtn").onclick = () => $("avatarFile").click();
  $("profilePageCoverBtn").onclick = () => $("coverFile").click();
  $("accountCoverBtn").onclick = () => $("coverFile").click();
  $("coverFile").onchange = async (event) => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      toast("جارٍ رفع الغلاف…");
      const blob = await compressImage(file, 1600, 0.84);
      let coverUrl;
      try {
        coverUrl = (await uploadPublicImage(blob, `${crypto.randomUUID()}.webp`)).url;
      } catch (uploadError) {
        const path = `${me.id}/cover-${crypto.randomUUID()}.webp`;
        const uploaded = await db.storage.from("public-posts").upload(path, blob, { contentType: "image/webp" });
        if (uploaded.error) throw uploaded.error;
        coverUrl = publicUrl(path);
      }
      const { data, error } = await db.from("profiles").update({ cover_url: coverUrl })
        .eq("id", me.id).select("*").single();
      if (error) throw error;
      myProfile = data; if (data.is_owner) owner = data;
      if ($("page-profile").classList.contains("active")) openProfile(data, false);
      else renderAccount();
      toast("تغيّرت البانر");
    } catch (error) { toast(error.message || "تعذر رفع الغلاف"); }
  };
  $("profilePageSaveBtn").onclick = async () => {
    const displayName = $("profilePageNameInput").value.trim();
    const value = cleanUsername($("profilePageUsernameInput").value);
    if (!displayName) return toast("اكتب الاسم الظاهر");
    const problem = usernameError(value);
    if (problem) return toast(problem);
    const { data, error } = await db.from("profiles")
      .update({ display_name: displayName, username: value })
      .eq("id", me.id).select("*").single();
    if (error) return toast(/duplicate|unique/i.test(error.message || "")
      ? "اسم المستخدم مأخوذ، اختر اسمًا ثانيًا" : "تعذر حفظ التعديلات");
    myProfile = data; if (data.is_owner) { owner = data; renderOwner(); }
    renderAccount(); loadFeed();
    history.replaceState({ profile: data.username }, "", `/@${data.username}`);
    openProfile(data, false);
    toast("حُفظت صفحتك الشخصية");
  };
  $("profilePageMessageBtn").onclick = () => {
    if (profileTarget) openDmWith(profileTarget);
  };
  window.addEventListener("popstate", () => {
    const match = location.pathname.match(/^\/@([a-z0-9._]{3,24})\/?$/i);
    if (match) openProfileByUsername(match[1].toLowerCase());
    else showPage("home");
  });
  const profileMatch = location.pathname.match(/^\/@([a-z0-9._]{3,24})\/?$/i);
  if (profileMatch) {
    const waitProfile = setInterval(() => {
      if (db && me) { clearInterval(waitProfile); openProfileByUsername(profileMatch[1].toLowerCase()); }
    }, 400);
    setTimeout(() => clearInterval(waitProfile), 15000);
  }

  $("saveProfileBtn").onclick = async () => {
    const displayName = $("displayNameInput").value.trim();
    if (!displayName) return;
    const { data, error } = await db.from("profiles")
      .update({ display_name: displayName }).eq("id", me.id).select("*").single();
    if (error) return toast("تعذر حفظ الاسم");
    myProfile = data; if (data.is_owner) { owner = data; renderOwner(); } renderAccount(); loadFeed(); toast("حُفظ الاسم");
  };
  $("avatarBtn").onclick = () => $("avatarFile").click();
  $("avatarFile").onchange = async (event) => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      const blob = await compressImage(file, 512, 0.86);
      const path = `${me.id}/avatar-${crypto.randomUUID()}.webp`;
      let result = await db.storage.from("public-posts").upload(path, blob, { contentType: "image/webp" });
      if (result.error) throw result.error;
      result = await db.from("profiles").update({ avatar_url: publicUrl(path) })
        .eq("id", me.id).select("*").single();
      if (result.error) throw result.error;
      myProfile = result.data; if (result.data.is_owner) { owner = result.data; renderOwner(); }
      renderAccount(); setAvatar($("profilePageAvatar"), result.data, "?");
      toast("تغيّرت صورتك");
    } catch (error) { toast(error.message || "تعذر تغيير الصورة"); }
  };

  $("accountGrid").addEventListener("click", (event) => {
    const img = event.target.closest("img[data-full]");
    if (img) openViewer(img.dataset.full);
  });
  $("viewMyPageBtn").onclick = () => {
    if (!myProfile) return;
    if (!myProfile.username) {
      toast("اختر اسم مستخدم أولًا عشان يصير لك رابط صفحة");
      $("editAccountBox").classList.remove("hidden");
      $("editAccountBtn").classList.add("open");
      $("editAccountBtn").setAttribute("aria-expanded", "true");
      $("usernameInput").focus();
      return;
    }
    openProfile(myProfile);
  };
  $("editAccountBtn").onclick = () => {
    const box = $("editAccountBox");
    const open = box.classList.toggle("hidden") === false;
    $("editAccountBtn").classList.toggle("open", open);
    $("editAccountBtn").setAttribute("aria-expanded", String(open));
  };

  setAuthMode("login");
  initAuth().catch((error) => {
    console.warn(error);
    renderFeed();
  });
})();
