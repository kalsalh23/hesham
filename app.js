/* =====================================================
   عيادة د. هشام الخطاب — منطق لوحة التحكم
   ===================================================== */

const sb = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

/* ---------- عناصر عامة ---------- */
const $ = (id) => document.getElementById(id);
const screens = { splash: $("splash"), login: $("login"), dashboard: $("dashboard") };
const views = { home: $("homeView"), newPatient: $("newPatientView"), returning: $("returningView"), archive: $("archiveView") };

function showScreen(name) {
  Object.values(screens).forEach((s) => s.classList.remove("active"));
  screens[name].classList.add("active");
  window.scrollTo(0, 0);
}

function showView(name) {
  Object.values(views).forEach((v) => (v.hidden = true));
  views[name].hidden = false;
  $("navHome").classList.toggle("active", name === "home");
  $("navArchive").classList.toggle("active", name === "archive");
  window.scrollTo(0, 0);
}

let toastTimer;
function toast(msg, type = "success") {
  const t = $("toast");
  t.textContent = msg;
  t.className = "toast " + type;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 3500);
}

function fmtDate(d) {
  if (!d) return "—";
  const date = new Date(d);
  if (isNaN(date)) return "—";
  return date.toLocaleDateString("ar-EG", { year: "numeric", month: "long", day: "numeric" });
}

/* التاريخ المحلي للجهاز بصيغة YYYY-MM-DD (بدل التوقيت العالمي) */
function localDate() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

/* ضغط الصورة محلياً إلى data URL مصغّر (لتخفيف ما يُرفع) */
function compressImage(file, maxSide = 900, quality = 0.72) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.onerror = reject;
      img.src = reader.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

/* رفع صورة الوصفة إلى Supabase Storage وإرجاع رابطها العام.
   بدل تخزين الصورة كنص Base64 داخل الجدول (الذي يملأ قاعدة البيانات ويتوقف
   الإدخال عند ~1000 مريض)، تُخزَّن الصور في Storage ويبقى الجدول خفيفاً. */
async function uploadPrescriptionPhoto(file) {
  const dataUrl = await compressImage(file);
  const blob = await (await fetch(dataUrl)).blob();
  const safeName = (file.name || "photo").replace(/[^a-zA-Z0-9_.-]/g, "_");
  const folder = currentPatient ? currentPatient.id : "misc";
  const path = `${folder}/${Date.now()}-${safeName}`;
  const { error } = await sb.storage.from("prescriptions").upload(path, blob, { contentType: "image/jpeg", upsert: false });
  if (error) throw error;
  const { data } = sb.storage.from("prescriptions").getPublicUrl(path);
  return data.publicUrl;
}

/* =====================================================
   تسلسل الشاشات: ترحيب 3 ثوانٍ ← دخول ← لوحة التحكم
   ===================================================== */

const remembered = sessionStorage.getItem("clinic_auth") === "1";
window.addEventListener("load", () => {
  if (remembered) {
    showScreen("dashboard");
    showView("home");
  } else {
    showScreen("splash");
    setTimeout(() => showScreen("login"), 3000);
  }
});

$("loginForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const email = $("loginEmail").value.trim().toLowerCase();
  const pass = $("loginPass").value;
  if (email === ADMIN_EMAIL.toLowerCase() && pass === ADMIN_PASSWORD) {
    sessionStorage.setItem("clinic_auth", "1");
    $("loginError").hidden = true;
    showScreen("dashboard");
    showView("home");
    $("loginForm").reset();
  } else {
    $("loginError").hidden = false;
  }
});

$("logoutBtn").addEventListener("click", (e) => {
  e.preventDefault();
  sessionStorage.removeItem("clinic_auth");
  showScreen("login");
  $("loginForm").reset();
});

$("navHome").addEventListener("click", (e) => { e.preventDefault(); showView("home"); });
$("navArchive").addEventListener("click", (e) => { e.preventDefault(); loadArchive(); showView("archive"); });

/* أزرار الرجوع */
document.querySelectorAll("[data-back]").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (btn.closest("#returningView")) { resetReturning(); showView("returning"); }
    else if (editingPatientId) {
      const src = editSourceView;
      resetPatientFormMode();
      if (src === "archive") { loadArchive(); showView("archive"); }
      else showView("returning");
    }
    else showView("home");
  });
});

/* =====================================================
   بطاقة: مريض جديد / تعديل بيانات مريض
   ===================================================== */
let editingPatientId = null;

/* إعادة النموذج إلى وضع «إضافة مريض جديد» */
function resetPatientFormMode() {
  editingPatientId = null;
  $("newPatientHeading").textContent = "إضافة مريض جديد";
  $("savePatientBtn").textContent = "حفظ المريض";
}

$("cardNewPatient").addEventListener("click", () => {
  resetPatientFormMode();
  $("newPatientForm").reset();
  showView("newPatient");
});

$("newPatientForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("savePatientBtn");
  const name = $("pName").value.trim();
  const phone = $("pPhone").value.trim();

  if (!name) { toast("اسم المريض مطلوب", "error"); return; }

  btn.disabled = true;
  btn.textContent = "جارٍ الحفظ…";
  try {
    // فحص التكرار: نفس رقم الهاتف مسجّل سابقاً (اختياري الآن — مع استثناء المريض نفسه أثناء التعديل)
    if (phone) {
      let dupQuery = sb.from("patients").select("id, name, phone").eq("phone", phone);
      if (editingPatientId) dupQuery = dupQuery.neq("id", editingPatientId);
      const { data: dup, error: dupErr } = await dupQuery.maybeSingle();
      if (dupErr) throw dupErr;
      if (dup) {
        toast(`تم رفض الحفظ: رقم الهاتف مسجّل مسبقاً باسم «${dup.name}»`, "error");
        return;
      }
    }

    const record = {
      name,
      phone: phone || null,
      age: $("pAge").value.trim() || null,
      gender: $("pGender").value || null,
      address: $("pAddress").value.trim() || null,
      chronic: $("pChronic").value.trim() || null,
      condition: $("pCondition").value.trim(),
      diagnosis: $("pDiagnosis").value.trim() || null,
      labs: $("pLabs").value.trim() || null,
      prescription: $("pPrescription").value.trim() || null,
      notes: $("pNotes").value.trim() || null,
    };

    if (editingPatientId) {
      /* وضع التعديل: تحديث بيانات المريض الحالي والعودة لملفه */
      const editId = editingPatientId;
      const { error: upErr } = await sb.from("patients").update(record).eq("id", editId);
      if (upErr) throw upErr;

      toast(`تم تحديث بيانات المريض «${name}» بنجاح`, "success");
      resetPatientFormMode();
      $("newPatientForm").reset();
      await openPatient(editId);
      showView("returning");
    } else {
      /* وضع الإضافة: مريض جديد + مراجعة أولى */
      record.created_at = new Date().toISOString();
      record.last_visit = new Date().toISOString();

      const { data: inserted, error: insErr } = await sb.from("patients").insert(record).select().single();
      if (insErr) throw insErr;

      await sb.from("visits").insert({
        patient_id: inserted.id,
        visit_date: localDate(),
        diagnosis: "زيارة أولى — تسجيل المريض",
        prescription: $("pPrescription").value.trim() || null,
        notes: null,
        photo: null,
        created_at: new Date().toISOString(),
      });

      toast(`تم حفظ المريض «${name}» بنجاح في سجل المراجعين`, "success");
      $("newPatientForm").reset();
      showView("home");
    }
  } catch (err) {
    console.error(err);
    toast("حدث خطأ أثناء الحفظ: " + (err.message || err), "error");
  } finally {
    btn.disabled = false;
    btn.textContent = editingPatientId ? "حفظ التعديلات" : "حفظ المريض";
  }
});

/* ---------- فتح نموذج تعديل بيانات مريض (من ملفه أو من الأرشيف) ---------- */
let editSourceView = "details"; // من أين فُتح التعديل: details أو archive
function openEditPatientForm(patient) {
  if (!patient) return;
  editingPatientId = patient.id;
  editSourceView = !$("archiveView").hidden ? "archive" : "details";
  $("newPatientHeading").textContent = "تعديل بيانات المريض";
  $("savePatientBtn").textContent = "حفظ التعديلات";

  $("pName").value = patient.name || "";
  $("pPhone").value = patient.phone || "";
  $("pAge").value = patient.age ?? "";
  $("pGender").value = patient.gender || "";
  $("pAddress").value = patient.address || "";
  $("pChronic").value = patient.chronic || "";
  $("pCondition").value = patient.condition || "";
  $("pDiagnosis").value = patient.diagnosis || "";
  $("pLabs").value = patient.labs || "";
  $("pPrescription").value = patient.prescription || "";
  $("pNotes").value = patient.notes || "";
  showView("newPatient");
  window.scrollTo(0, 0);
}

/* ---------- حذف مريض من الأرشيف (مع كل مراجعاته) بعد تأكيد ---------- */
async function deletePatientFlow(patient, fromArchive) {
  if (!patient) return;
  if (!confirm(`هل تريد فعلاً حذف المريض «${patient.name}» وكل مراجعاته من الأرشيف؟ لا يمكن التراجع عن هذه العملية.`)) return;

  const { error } = await sb.from("patients").delete().eq("id", patient.id);
  if (error) {
    console.error(error);
    toast("تعذّر حذف المريض: " + error.message, "error");
    return;
  }
  toast(`تم حذف المريض «${patient.name}» وكل مراجعاته من الأرشيف`, "success");

  if (fromArchive) {
    // إعادة تحميل الصفحة الحالية والأعداد من الخادم بعد الحذف (مع الحفاظ على موضع الترقيم)
    try {
      const { data: stats } = await sb.rpc("patient_stats");
      $("statTotal").textContent = stats?.total_patients ?? "—";
      $("statVisits").textContent = stats?.total_visits ?? "—";
    } catch (e) { console.error(e); }
    await fetchArchivePage();
    if (currentPatient && currentPatient.id === patient.id) resetReturning();
  } else {
    resetReturning();
    showView("home");
  }
}

$("editPatientBtn").addEventListener("click", () => openEditPatientForm(currentPatient));
$("deletePatientBtn").addEventListener("click", () => deletePatientFlow(currentPatient, false));

/* =====================================================
   بطاقة: مريض مراجع — بحث فوري واقتراحات
   ===================================================== */
$("cardReturning").addEventListener("click", () => {
  resetReturning();
  showView("returning");
});

let currentPatient = null;
let currentVisits = [];
let searchTimer;

function resetReturning() {
  $("searchInput").value = "";
  $("searchResults").hidden = true;
  $("patientDetails").hidden = true;
  $("visitFormCard").hidden = true;
  currentPatient = null;
  currentVisits = [];
}

$("searchInput").addEventListener("input", () => {
  clearTimeout(searchTimer);
  const q = $("searchInput").value.trim();
  if (!q) { $("searchResults").hidden = true; return; }
  searchTimer = setTimeout(() => searchPatients(q), 200);
});

async function searchPatients(q) {
  const esc = q.replace(/[%_,()]/g, (m) => "\\" + m);
  const { data, error } = await sb
    .from("patients")
    .select("id, name, phone, created_at")
    .or(`name.ilike.%${esc}%,phone.ilike.%${esc}%`)
    .order("name")
    .limit(8);
  if (error) { console.error(error); return; }
  const box = $("searchResults");
  box.innerHTML = "";
  if (!data.length) {
    box.innerHTML = `<li class="search-empty">لا توجد نتائج مطابقة — تأكد من الاسم أو الرقم، أو أضف المريض من بطاقة «مريض جديد»</li>`;
  } else {
    data.forEach((p) => {
      const li = document.createElement("li");
      li.innerHTML = `<strong>${escapeHtml(p.name)}</strong><small>${escapeHtml(p.phone || "بدون رقم")}</small>`;
      li.addEventListener("click", () => {
        $("searchInput").value = p.name;
        box.hidden = true;
        openPatient(p.id);
      });
      box.appendChild(li);
    });
  }
  box.hidden = false;
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

async function openPatient(id) {
  const { data: p, error } = await sb.from("patients").select("*").eq("id", id).maybeSingle();
  if (error || !p) { toast("تعذّر جلب بيانات المريض", "error"); return; }
  currentPatient = p;

  const { data: visits } = await sb
    .from("visits")
    .select("*")
    .eq("patient_id", id)
    .order("visit_date", { ascending: false })
    .order("created_at", { ascending: false });
  currentVisits = visits || [];

  $("dName").textContent = p.name;
  $("dAvatar").textContent = p.name.trim().charAt(0) || "؟";
  $("dSince").textContent = "مسجّل منذ: " + fmtDate(p.created_at);
  $("dLastVisit").textContent = fmtDate(p.last_visit || p.created_at);
  $("dPhone").textContent = p.phone || "—";
  $("dAge").textContent = p.age || "—";
  $("dGender").textContent = p.gender || "—";
  $("dAddress").textContent = p.address || "—";
  $("dChronic").textContent = p.chronic || "لا يوجد";
  $("dCondition").textContent = p.condition || "—";
  $("dDiagnosis").textContent = p.diagnosis || "—";
  $("dLabs").textContent = p.labs || "—";
  $("dPrescription").textContent = p.prescription || "—";
  $("dNotes").textContent = p.notes || "—";

  if (p.photo) {
    $("dPhoto").src = p.photo;
    $("dPhotoSection").hidden = false;
  } else {
    $("dPhotoSection").hidden = true;
  }

  const list = $("dVisitsList");
  list.innerHTML = "";
  if (!currentVisits.length) {
    list.innerHTML = `<li class="visit-empty">لا توجد مراجعات مسجّلة بعد</li>`;
  } else {
    currentVisits.forEach((v) => {
      const li = document.createElement("li");
      li.innerHTML =
        `<div class="visit-date">${fmtDate(v.visit_date)}</div>` +
        (v.diagnosis ? `<div class="visit-body"><b>التشخيص:</b> ${escapeHtml(v.diagnosis)}</div>` : "") +
        (v.prescription ? `<div class="visit-body"><b>الوصفة:</b> ${escapeHtml(v.prescription)}</div>` : "") +
        (v.vitals ? `<div class="visit-body"><b>القياسات:</b> ${escapeHtml(v.vitals)}</div>` : "") +
        (v.notes ? `<div class="visit-body"><b>ملاحظات:</b> ${escapeHtml(v.notes)}</div>` : "") +
        (v.photo ? `<div class="visit-photo"><img src="${v.photo}" alt="صورة الدواء / الوصفة"></div>` : "");
      // النقر على المراجعة ينقل إليها ويبرزها ويختارها تلقائياً للتنزيل PDF
      li.addEventListener("click", () => {
        document.querySelectorAll("#dVisitsList li.visit-selected").forEach((x) => x.classList.remove("visit-selected"));
        li.classList.add("visit-selected");
        li.scrollIntoView({ behavior: "smooth", block: "center" });
        const sel = $("pdfVisitSelect");
        if (currentVisits[0] && currentVisits[0].id === v.id) sel.value = "latest";
        else if ([...sel.options].some((o) => o.value === v.id)) sel.value = v.id;
        toast(`تم اختيار مراجعة ${fmtDate(v.visit_date)} — جاهزة للتنزيل بصيغة PDF`);
      });
      list.appendChild(li);
    });
  }

  fillPdfVisitSelect();

  $("patientDetails").hidden = false;
  $("visitFormCard").hidden = true;
  $("searchResults").hidden = true;
}

/* ---------- مراجعة جديدة ---------- */
$("newVisitBtn").addEventListener("click", () => {
  $("vPatientName").textContent = currentPatient.name;
  $("visitForm").reset();
  $("vDate").value = localDate();
  vPhotoData = null;
  $("vPhotoPreviewWrap").hidden = true;
  $("visitFormCard").hidden = false;
  $("visitFormCard").scrollIntoView({ behavior: "smooth" });
});

$("cancelVisitBtn").addEventListener("click", () => ($("visitFormCard").hidden = true));

let vPhotoData = null;
$("vPhoto").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    vPhotoData = await uploadPrescriptionPhoto(file);
    $("vPhotoPreview").src = vPhotoData;
    $("vPhotoPreviewWrap").hidden = false;
  } catch {
    toast("تعذّر قراءة الصورة", "error");
  }
});
$("vRemovePhoto").addEventListener("click", () => {
  vPhotoData = null;
  $("vPhoto").value = "";
  $("vPhotoPreviewWrap").hidden = true;
});

$("visitForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("saveVisitBtn");
  btn.disabled = true;
  btn.textContent = "جارٍ الحفظ…";
  try {
    const visitDate = $("vDate").value || localDate();
    const { error } = await sb.from("visits").insert({
      patient_id: currentPatient.id,
      visit_date: visitDate,
      vitals: $("vVitals").value.trim() || null,
      diagnosis: $("vDiagnosis").value.trim() || null,
      prescription: $("vPrescription").value.trim() || null,
      notes: $("vNotes").value.trim() || null,
      photo: vPhotoData || null,
      created_at: new Date().toISOString(),
    });
    if (error) throw error;

    await sb.from("patients").update({ last_visit: visitDate }).eq("id", currentPatient.id);

    toast("تم حفظ المراجعة الجديدة وتحديث الأرشيف", "success");
    $("visitFormCard").hidden = true;
    await openPatient(currentPatient.id);
  } catch (err) {
    console.error(err);
    toast("حدث خطأ أثناء حفظ المراجعة: " + (err.message || err), "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "حفظ المراجعة";
  }
});

/* =====================================================
   حفظ الكشفية PDF — آخر مراجعة / مراجعة سابقة / الكشفية الكاملة
   ===================================================== */

/* كتلة مراجعة واحدة لورقة PDF (تشمل صورة الدواء / الوصفة إن وجدت) */
function pdfVisitBlock(v) {
  return `
    <div class="ps-visit">
      <div class="ps-visit-date">${fmtDate(v.visit_date)}</div>
      ${v.vitals ? `<p><b>القياسات:</b> ${escapeHtml(v.vitals)}</p>` : ""}
      ${v.diagnosis ? `<p><b>التشخيص:</b> ${escapeHtml(v.diagnosis)}</p>` : ""}
      ${v.prescription ? `<p><b>الوصفة:</b> ${escapeHtml(v.prescription)}</p>` : ""}
      ${v.notes ? `<p><b>ملاحظات:</b> ${escapeHtml(v.notes)}</p>` : ""}
      ${v.photo ? `<img src="${v.photo}" alt="صورة الدواء / الوصفة">` : ""}
    </div>`;
}

/* تعبئة قائمة اختيار نسخة الكشفية — الافتراضي: آخر مراجعة */
function fillPdfVisitSelect() {
  const sel = $("pdfVisitSelect");
  sel.innerHTML = "";
  if (currentVisits.length) {
    const latest = document.createElement("option");
    latest.value = "latest";
    latest.textContent = "آخر مراجعة — " + fmtDate(currentVisits[0].visit_date);
    sel.appendChild(latest);
  }
  const full = document.createElement("option");
  full.value = "full";
  full.textContent = "الكشفية الكاملة — جميع المراجعات";
  sel.appendChild(full);
  currentVisits.forEach((v, i) => {
    if (i === 0) return; // الأحدث مغطاة بخيار «آخر مراجعة»
    const opt = document.createElement("option");
    opt.value = v.id;
    opt.textContent = "مراجعة سابقة — " + fmtDate(v.visit_date);
    sel.appendChild(opt);
  });
  sel.value = currentVisits.length ? "latest" : "full";
}

$("pdfBtn").addEventListener("click", async () => {
  if (!currentPatient) return;
  const p = currentPatient;
  const btn = $("pdfBtn");
  btn.disabled = true;

  const mode = $("pdfVisitSelect").value || "latest";
  let visits;
  let scopeLabel;
  let fileTag;
  if (mode === "full") {
    visits = currentVisits;
    scopeLabel = "الكشفية الكاملة — جميع المراجعات";
    fileTag = "كاملة";
  } else {
    const v = mode === "latest" ? currentVisits[0] : currentVisits.find((x) => x.id === mode) || currentVisits[0];
    visits = v ? [v] : [];
    scopeLabel = "مراجعة بتاريخ: " + fmtDate(v ? v.visit_date : p.last_visit || p.created_at);
    fileTag = v && v.visit_date ? v.visit_date : "مراجعة";
  }

  /* صورة الوصفة الأولية تُعرض منفصلة فقط إذا لم تظهر ضمن أي مراجعة */
  const photoSrc = p.photo && !currentVisits.some((x) => x.photo) ? p.photo : null;

  $("pdfSheet").innerHTML = `
    <div class="ps-header">
      <h1>عيادة د. هشام الخطاب</h1>
      <p>${scopeLabel} — تاريخ الإصدار: ${fmtDate(new Date())}</p>
    </div>
    <h3>بيانات المريض</h3>
    <table>
      <tr><td class="k">اسم المريض</td><td>${escapeHtml(p.name)}</td></tr>
      <tr><td class="k">رقم الهاتف</td><td dir="ltr" style="text-align:right">${escapeHtml(p.phone)}</td></tr>
      <tr><td class="k">العمر</td><td>${escapeHtml(p.age) || "—"}</td></tr>
      <tr><td class="k">الجنس</td><td>${escapeHtml(p.gender) || "—"}</td></tr>
      <tr><td class="k">العنوان</td><td>${escapeHtml(p.address) || "—"}</td></tr>
      <tr><td class="k">الأمراض المزمنة / الحساسية</td><td>${escapeHtml(p.chronic) || "لا يوجد"}</td></tr>
      <tr><td class="k">الحالة المرضية</td><td>${escapeHtml(p.condition) || "—"}</td></tr>
      <tr><td class="k">التشخيص</td><td>${escapeHtml(p.diagnosis) || "—"}</td></tr>
      <tr><td class="k">التحاليل المجرأة</td><td>${escapeHtml(p.labs) || "—"}</td></tr>
      <tr><td class="k">الوصفة الطبية</td><td>${escapeHtml(p.prescription) || "—"}</td></tr>
      <tr><td class="k">ملاحظات</td><td>${escapeHtml(p.notes) || "—"}</td></tr>
      <tr><td class="k">تاريخ آخر مراجعة</td><td>${fmtDate(p.last_visit || p.created_at)}</td></tr>
    </table>
    <h3>${mode === "full" ? "سجل المراجعات" : "بيانات المراجعة"}</h3>
    ${visits.length ? visits.map(pdfVisitBlock).join("") : "<p style='font-size:13px'>لا توجد مراجعات مسجّلة.</p>"}
    ${photoSrc ? `<h3>صورة الوصفة الطبية</h3><img src="${photoSrc}">` : ""}
    <div class="ps-footer">
      <p>توقيع الطبيب: د. هشام الخطاب</p>
      <small>هذه الكشفية صادرة إلكترونياً من نظام عيادة د. هشام الخطاب</small>
    </div>`;

  try {
    /* إصلاحان لخلاء PDF:
       1) html2canvas لا يصوّر عنصر مخفي بـ display:none — لذلك نُظهر الورقة فعلياً قبل التصوير.
       2) خطأ معروف في html2canvas: التصوير والصفحة مُمرّرة للأسفل يعطي صفحات بيضاء —
          لذلك نعيد التمرير لأعلى الصفحة فوراً ونثبّت خيارات scrollX/scrollY على الصفر. */
    $("pdfSheet").classList.add("rendering");
    window.scrollTo(0, 0);

    await document.fonts.ready;
    await new Promise((r) => setTimeout(r, 300)); // ضمان اكتمال التخطيط وتحميل الصور

    await html2pdf().set({
      margin: [10, 10, 10, 10],
      filename: `كشفية-${p.name.replace(/\s+/g, "-")}-${fileTag}.pdf`,
      image: { type: "jpeg", quality: 0.92 },
      html2canvas: { scale: 2, useCORS: true, scrollX: 0, scrollY: 0, backgroundColor: "#ffffff" },
      jsPDF: { unit: "mm", format: "a4", orientation: "portrait" },
      pagebreak: { avoid: ["tr", ".ps-visit"] },
    }).from($("pdfSheet")).save();
    toast("تم تنزيل الكشفية بصيغة PDF", "success");
  } catch (err) {
    console.error(err);
    toast("تعذّر إنشاء ملف PDF", "error");
  } finally {
    $("pdfSheet").classList.remove("rendering");
    btn.disabled = false;
  }
});

/* =====================================================
   أرشيف المرضى
   ===================================================== */
let archivePage = 0;
const ARCHIVE_PAGE_SIZE = 25;
let archiveQuery = "";

async function loadArchive() {
  archivePage = 0;
  archiveQuery = "";
  $("archiveSearch").value = "";
  // العدد الفعلي من قاعدة البيانات عبر دالة RPC (يتجاوز حد 1000 ولا يتأثر بحدود PostgREST)
  try {
    const { data: stats } = await sb.rpc("patient_stats");
    $("statTotal").textContent = stats?.total_patients ?? "—";
    $("statVisits").textContent = stats?.total_visits ?? "—";
  } catch (e) { console.error(e); }
  await fetchArchivePage();
}

async function fetchArchivePage() {
  const body = $("archiveBody");
  body.innerHTML = `<tr><td colspan="7" style="color:var(--muted)">جارٍ تحميل الأرشيف…</td></tr>`;
  try {
    // جلب الأعمدة الخفيفة فقط (بدون photo/Base64) + ترقيم على الخادم للسرعة
    let query = sb
      .from("patients")
      .select("id, name, phone, condition, diagnosis, created_at, last_visit", { count: "exact" })
      .order("created_at", { ascending: false });

    const needle = archiveQuery.trim();
    if (needle) {
      const esc = needle.replace(/[%_,()]/g, (m) => "\\" + m);
      query = query.or(`name.ilike.%${esc}%,phone.ilike.%${esc}%`);
    }

    const from = archivePage * ARCHIVE_PAGE_SIZE;
    const { data, error, count } = await query.range(from, from + ARCHIVE_PAGE_SIZE - 1);
    if (error) throw error;

    renderArchive(data || []);
    const total = count ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / ARCHIVE_PAGE_SIZE));
    $("pageInfo").textContent = total
      ? `صفحة ${archivePage + 1} من ${totalPages} — ${total} مريض`
      : "لا نتائج";
    $("pagePrev").disabled = archivePage <= 0;
    $("pageNext").disabled = archivePage + 1 >= totalPages;
  } catch (err) {
    console.error(err);
    body.innerHTML = `<tr><td colspan="7" style="color:var(--danger)">تعذّر تحميل الأرشيف: ${escapeHtml(err.message || err)}</td></tr>`;
  }
}

function renderArchive(rows) {
  const body = $("archiveBody");
  body.innerHTML = "";
  if (!rows.length) {
    body.innerHTML = `<tr class="archive-empty"><td colspan="7">${archiveQuery.trim() ? "لا توجد نتائج مطابقة" : "الأرشيف فارغ — أضف أول مريض من بطاقة «مريض جديد»"}</td></tr>`;
    return;
  }
  const startNo = archivePage * ARCHIVE_PAGE_SIZE;
  rows.forEach((p, i) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${startNo + i + 1}</td>
      <td><strong>${escapeHtml(p.name)}</strong></td>
      <td dir="ltr" style="text-align:right">${escapeHtml(p.phone || "—")}</td>
      <td>${escapeHtml((p.condition || "").slice(0, 40))}${(p.condition || "").length > 40 ? "…" : ""}</td>
      <td>${escapeHtml((p.diagnosis || "").slice(0, 40))}${(p.diagnosis || "").length > 40 ? "…" : ""}</td>
      <td>${fmtDate(p.created_at)}</td>
      <td>${fmtDate(p.last_visit || p.created_at)}</td>
      <td><div class="row-actions">
        <button class="open-btn">عرض</button>
        <button class="edit-btn">تعديل</button>
        <button class="del-btn">حذف</button>
      </div></td>`;
    tr.querySelector(".open-btn").addEventListener("click", () => {
      showView("returning");
      $("searchInput").value = p.name;
      openPatient(p.id);
    });
    tr.querySelector(".edit-btn").addEventListener("click", () => openEditPatientForm(p));
    tr.querySelector(".del-btn").addEventListener("click", () => deletePatientFlow(p, true));
    body.appendChild(tr);
  });
}

let archiveSearchTimer;
$("archiveSearch").addEventListener("input", (e) => {
  clearTimeout(archiveSearchTimer);
  archiveSearchTimer = setTimeout(() => {
    archiveQuery = e.target.value;
    archivePage = 0;
    fetchArchivePage();
  }, 250);
});

$("pagePrev").addEventListener("click", () => {
  if (archivePage > 0) { archivePage--; fetchArchivePage(); }
});
$("pageNext").addEventListener("click", () => {
  archivePage++; fetchArchivePage();
});
