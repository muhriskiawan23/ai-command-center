// A failed search is not permission to try another paid provider or claim fresh facts.
// This policy is only about the existing, metered text-answer path.
const stableCategories = new Set(["education", "general", "company", "technology"]);
const volatile = /\b(?:terbaru|terkini|sekarang|hari ini|minggu ini|bulan ini|tahun ini|besok|kemarin|masih buka|jadwal|harga|biaya|tarif|pendaftaran|akreditasi|peringkat|ranking|lokasi|alamat|kontak|nomor telepon|lowongan|gaji|beasiswa|kuota|saham|kurs|cuaca|berita|peraturan|undang-undang|putusan|medis|obat|dosis|diagnosis|latest|current|today|tomorrow|yesterday|this (?:week|month|year)|next|recent|upcoming|live|open now|deadline|admission|application|accreditation|ranking|price|fee|cost|salary|jobs?|vacanc(?:y|ies)|address|contact|phone|stock|exchange rate|weather|news|law|legal|regulation|medical|medicine|dosage|diagnos(?:is|e)|available|availability)\b/iu;
const explicitEvidence = /\b(?:hanya sumber|berdasarkan sumber|dengan sumber|sertakan sumber|sumber resmi|sitasi|kutipan|bukti|verifikasi|source[s]? only|official source[s]?|with sources|cite|citation[s]?|verified|verify|evidence)\b/iu;
const highStakes = /\b(?:kesehatan|pengobatan|penyakit|keuangan|finansial|investasi|pajak|utang|kredit|pinjaman|pidana|hukum|imigrasi|visa|health|treatment|disease|finance|financial|investment|tax|loan|immigration|visa|court|emergency)\b/iu;

export function canGiveUnverifiedOverview(plan, message = "") {
  if (!stableCategories.has(plan?.category) || typeof plan.query !== "string" || !plan.query.trim()) return false;
  const request = message + "\n" + plan.query;
  return !volatile.test(request) && !explicitEvidence.test(request) && !highStakes.test(request) &&
    !/\b(?:20\d{2}|19\d{2})\b/.test(request);
}

export const UNVERIFIED_OVERVIEW_RULES = "SEARCH UNAVAILABLE: No usable live external sources were returned for this turn. Give a genuinely helpful overview of stable, widely established background only, using general model knowledge. Say when a detail is uncertain; omit dates, statistics, exact addresses, named current officials, current programs, prices, accreditation status, admissions, deadlines, and other changeable facts unless supplied by the user as context. Do not pretend to have browsed, cite sources, give links, claim verification, or invent details. Lead with the subject and the substantive answer, not the tool failure. Cover the most useful aspects at a natural depth, with specific reliable background, meaningful distinctions and practical context. Use headings only when useful. Respect explicit length, format and tone. The server appends a short verification note: do not repeat a search disclaimer, add boilerplate, or end with a generic follow-up question. If the requested facts cannot be responsibly answered, identify the particular gap rather than guessing. Do not call tools.";

const advice = {
  education: ["Untuk informasi pendidikan, periksa situs resmi institusi dan direktori pendidikan pemerintah. Cocokkan program, status akreditasi, biaya, dan persyaratan langsung pada sumber resmi.", "For education information, consult the institution and official education directories. Verify programs, accreditation, fees and entry requirements directly."],
  company: ["Periksa situs resmi perusahaan dan registri badan usaha yang relevan. Cocokkan identitas, kontak, dan informasi yang dibutuhkan sebelum mengambil keputusan.", "Check the company's official site and the relevant business registry. Verify its identity, contact information and the details you need before acting."],
  jobs: ["Periksa halaman karier resmi pemberi kerja atau portal lowongan tepercaya. Cocokkan jabatan, lokasi, persyaratan, tenggat, dan status lowongan; jangan membayar biaya perekrutan yang tidak jelas.", "Check official employer careers pages or trusted job portals. Verify role, location, requirements, deadline and vacancy status; avoid unexplained recruitment fees."],
  agency: ["Periksa registri perizinan lembaga yang berwenang dan situs resmi agensi. Pastikan izin, layanan, biaya dan penawaran benar-benar sesuai kebutuhan.", "Check the competent licensing authority and official agency pages. Verify licensing, services, costs and the actual offer."],
  news: ["Bandingkan pernyataan resmi dan pemberitaan dari beberapa media tepercaya dengan tanggal publikasi yang jelas. Saya tidak dapat memastikan kejadian terbaru tanpa sumber.", "Compare official statements with independently dated reporting from reputable outlets. I cannot confirm the latest events without sources."],
  politics: ["Periksa pengumuman resmi instansi terkait dan laporan independen bertanggal. Status atau pernyataan terkini belum dapat dipastikan.", "Check dated official announcements and independent reporting. Current status or statements cannot be confirmed."],
  local: ["Periksa situs atau profil resmi tempat terkait. Konfirmasi alamat, jam buka dan ketersediaan langsung sebelum berkunjung.", "Check the venue's official website or listing. Confirm address, opening hours and availability before visiting."],
  product: ["Bandingkan spesifikasi resmi dan penawaran penjual tepercaya. Pastikan harga, stok, garansi dan biaya tambahan pada saat pembelian.", "Compare official specifications and reputable sellers. Confirm price, stock, warranty and additional charges at purchase."],
  technology: ["Periksa dokumentasi resmi dan catatan rilis versi yang digunakan. Cocokkan fitur, kompatibilitas dan perubahan sebelum menerapkannya.", "Check official documentation and release notes for the relevant version. Verify features, compatibility and changes before applying them."],
  health: ["Untuk informasi kesehatan yang membutuhkan verifikasi, gunakan sumber otoritas kesehatan atau konsultasikan dengan tenaga kesehatan yang kompeten. Jangan mengandalkan dugaan untuk diagnosis atau pengobatan.", "For health information requiring verification, consult public-health authorities or a qualified clinician. Do not rely on guesses for diagnosis or treatment."],
  general: ["Periksa sumber primer yang relevan atau kirimkan materi yang ingin dianalisis. Saya dapat membantu menjelaskan dan membandingkannya tanpa mengklaim telah memverifikasi informasi terkini.", "Consult relevant primary sources or provide the material you want analyzed. I can help explain and compare it without claiming current verification."]
};

export function unavailableSearchNotice(language) {
  return language === "id"
    ? "Pencarian web belum menemukan sumber yang dapat dikutip. Informasi terkini belum dapat diverifikasi."
    : "Web search could not find a citable answer. Current information could not be verified.";
}

export function searchVerificationGuidance(plan, language) {
  return (advice[plan?.category] || advice.general)[language === "id" ? 0 : 1];
}

// Reject source-shaped output in an ungrounded answer instead of decorating it as cited evidence.
// This is a narrow display guard, not a guarantee that general model knowledge is factually correct.
export function usableUnverifiedOverview(value) {
  if (typeof value !== "string" || value.trim().length < 35) return false;
  if (/https?:\/\/|www\.|\]\s*\(|⟦\d+⟧|\[\d+\]|【[^】]+】/iu.test(value)) return false;
  if (/^\s*(?:\x60{3}(?:json)?\s*)?\{/i.test(value)) return false;
  return true;
}

export function formatSearchFallback(plan, language, overview, outcome) {
  const id = language === "id";
  const unavailable = outcome === "admission_unavailable";
  const capacity = outcome === "provider_capacity_unavailable";
  const capacityNotice = id ? "Kapasitas pencarian web sedang penuh. Kuota pencarian pribadi Anda tidak terpotong." : "Web search capacity is temporarily exhausted. Your personal search allowance was not charged.";
  const capacity = outcome === "provider_capacity_unavailable";
  const capacityNotice = id
    ? "Kapasitas pencarian web sedang tidak tersedia. Kuota pencarian pribadi tidak terpotong."
    : "Web search capacity is temporarily unavailable. Your personal search allowance was not deducted.";
  if (usableUnverifiedOverview(overview)) {
    // The answer comes first; there is just one server-owned caveat.
    const note = id
      ? "Catatan: Gambaran umum ini belum diverifikasi melalui pencarian web."
      : "Note: This general background has not been verified through web search.";
    return overview.trim() + "\n\n" + note + (capacity ? " " + capacityNotice : "");
  }
  const notice = capacity ? capacityNotice + (id ? " Informasi terkini belum dapat diverifikasi." : " Current information could not be verified.") : unavailable
    ? (id ? "Pencarian web belum dapat dijalankan karena batas penggunaan atau pemeriksaan akses. Informasi terkini belum dapat diverifikasi."
      : "Web search is not currently admitted due to usage limits or access checks. Current information could not be verified.")
    : unavailableSearchNotice(language);
  return notice + "\n\n" + searchVerificationGuidance(plan, language);
}
