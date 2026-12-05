// Phase 1 candidate. Deploy as a bound Apps Script web app after testing.
// Do not store credentials in this public repository.
var API_VERSION = '2.0.0-phase1';
var PUBLIC_PROFILE_KEYS = ['consultant_name','consultant_initials','consultant_title','consultant_phone','consultant_line','dealer_name','dealer_address','consultant_slogan','facebook_page_url','consultant_photo_url','line_qr_url'];
var MODEL_KEYS = ['model_id','model_name','category','category_label','price_thb','powertrain','seats','highlight','official_promo','dealer_bonus','official_url','active','image_url'];
var BANNER_KEYS = ['banner_id','badge','title','subtitle','discount_highlight','start_date','end_date','cta_text','target_model_id','active'];
var LEAD_HEADERS = ['Timestamp','Customer_Name','Phone_or_LINE','Occupation','Monthly_Income_THB','Existing_Debt_THB','Driving_Style','Interested_Model','Request_Type','Quote_Summary','PDPA_Consent','Status','Sales_Notes','Customer_Language','Auto_Translated_TH'];
function spreadsheet_() {
  var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  var ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Spreadsheet not configured');
  return ss;
}
function json_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}
function pick_(obj, keys) {
  var result = {};
  keys.forEach(function(k) { if (Object.prototype.hasOwnProperty.call(obj,k)) result[k] = obj[k]; });
  return result;
}
function requiredSheet_(ss, name) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) throw new Error('Missing sheet: ' + name);
  return sheet;
}
function digest_(value) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value, Utilities.Charset.UTF_8));
}
function translateBanner_(b, cache) {
  var fields = {badge:'badge',title:'title',subtitle:'subtitle',discount:'discount_highlight',cta:'cta_text'};
  var key = 'BN2_' + digest_(JSON.stringify(Object.keys(fields).map(function(k){return String(b[fields[k]] || '');})));
  try {
    var existing = cache.get(key);
    if (existing) return Object.assign(b, JSON.parse(existing));
    var tr = {};
    ['en','zh'].forEach(function(lang) {
      Object.keys(fields).forEach(function(k) {
        var v = String(b[fields[k]] || '');
        tr[k+'_'+lang] = v ? LanguageApp.translate(v,'th',lang === 'zh' ? 'zh-CN' : lang) : '';
      });
    });
    cache.put(key,JSON.stringify(tr),3600);
    return Object.assign(b,tr);
  } catch (err) { console.warn('Banner translation unavailable'); return b; }
}
function doGet() {
  try {
    var ss = spreadsheet_(), cache = CacheService.getScriptCache();
    var profile = pick_(readKeyValueSheet_(requiredSheet_(ss,'Profile_Config')),PUBLIC_PROFILE_KEYS);
    var models = readTableSheet_(requiredSheet_(ss,'Models_Promos')).map(function(m){return pick_(m,MODEL_KEYS);});
    var banners = readTableSheet_(requiredSheet_(ss,'Banners_News')).map(function(b){return translateBanner_(pick_(b,BANNER_KEYS),cache);});
    return json_({status:'ok',api_version:API_VERSION,generated_at:new Date().toISOString(),profile:profile,models:models,banners:banners});
  } catch (err) { console.error('CMS read failed'); return json_({status:'error',code:'CMS_UNAVAILABLE'}); }
}
function str_(value,max) {
  return String(value == null ? '' : value).trim().slice(0,max);
}
function cell_(value) {
  var v = String(value == null ? '' : value);
  // Prevent spreadsheet formula injection, preserve literal contact numbers.
  return /^[\s]*[=+\-@]/.test(v) || /^[0-9]/.test(v) ? "'"+v : v;
}
function money_(value) {
  if (value == null || value === '') return '';
  var n = Number(value);
  if (!isFinite(n) || n < 0 || n > 100000000) throw new Error('Invalid amount');
  return n;
}
function doPost(e) {
  var lock, locked = false, id = '';
  try {
    var raw = e && e.postData && e.postData.contents;
    if (!raw || raw.length > 12000) return json_({status:'error',code:'INVALID_PAYLOAD'});
    var d;
    try { d = JSON.parse(raw); } catch (_) { return json_({status:'error',code:'INVALID_JSON'}); }
    if (!d || typeof d !== 'object' || Array.isArray(d)) return json_({status:'error',code:'INVALID_PAYLOAD'});
    // Legacy client compatibility: only accept its explicit consent label, never default.
    if (d.pdpa_consent !== true && d.pdpa_consent !== 'ยินยอม (PDPA 2562)') return json_({status:'error',code:'CONSENT_REQUIRED'});
    var name = str_(d.customer_name,150), contact = str_(d.phone_or_line,150);
    if (!name || !contact || String(d.customer_name).length > 150 || String(d.phone_or_line).length > 150) return json_({status:'error',code:'CONTACT_REQUIRED'});
    id = d.request_id == null ? Utilities.getUuid() : String(d.request_id);
    if (!/^[A-Za-z0-9_-]{16,80}$/.test(id)) return json_({status:'error',code:'INVALID_REQUEST_ID'});
    var income, debt;
    try { income = money_(d.monthly_income_thb); debt = money_(d.existing_debt_thb); }
    catch (_) { return json_({status:'error',code:'INVALID_AMOUNT'}); }
    var lang = str_(d.customer_language || 'TH',2).toUpperCase();
    if (['TH','EN','ZH'].indexOf(lang) < 0) lang = 'TH';
    var summary = str_(d.quote_summary,3000), translated = '';
    if (summary && lang !== 'TH') {
      try { translated = LanguageApp.translate(summary,'','th'); } catch (_) { translated = '(แปลอัตโนมัติไม่สำเร็จ)'; }
    }
    var ss = spreadsheet_(), sheet = requiredSheet_(ss,'Leads');
    lock = LockService.getScriptLock();
    locked = lock.tryLock(15000);
    if (!locked) return json_({status:'error',code:'BUSY'});
    var headers = sheet.getRange(1,1,1,16).getValues()[0];
    if (LEAD_HEADERS.some(function(h,i){return String(headers[i]).trim() !== h;})) return json_({status:'error',code:'SCHEMA_MISMATCH'});
    if (headers[15] === '') sheet.getRange(1,16).setValue('Request_ID');
    else if (headers[15] !== 'Request_ID') return json_({status:'error',code:'SCHEMA_MISMATCH'});
    var last = sheet.getLastRow();
    if (last > 1 && sheet.getRange(2,16,last-1,1).createTextFinder(id).matchEntireCell(true).matchCase(true).findNext()) {
      return json_({status:'ok',request_id:id,duplicate:true});
    }
    sheet.appendRow([new Date(),cell_(name),cell_(contact),cell_(str_(d.occupation,150)),income,debt,cell_(str_(d.driving_style,100)),cell_(str_(d.interested_model,150)),cell_(str_(d.request_type,150)),cell_(summary),'ยินยอม (PDPA 2562)','ลูกค้าใหม่','',lang,cell_(translated),id]);
    SpreadsheetApp.flush();
    lock.releaseLock(); locked = false;
    // Notification failure must never turn a saved lead into a failed submission.
    var notified = false;
    try {
      var cfg = readKeyValueSheet_(requiredSheet_(ss,'Profile_Config'));
      var email = cfg.notify_email || Session.getEffectiveUser().getEmail();
      if (email) {
        MailApp.sendEmail(String(email),'[ลูกค้าใหม่] เว็บไซต์ Toyota Inthanon','มีลูกค้าใหม่ใน Leads กรุณาเปิดชีตที่จำกัดสิทธิ์:\n'+ss.getUrl()+'\nRequest ID: '+id);
        notified = true;
      }
    } catch (_) { console.warn('Lead notification failed'); }
    return json_({status:'ok',request_id:id,notification_sent:notified});
  } catch (err) {
    console.error('Lead processing failed');
    return json_({status:'error',code:'LEAD_UNAVAILABLE'});
  } finally { if (locked && lock) lock.releaseLock(); }
}
// Existing trigger remains callable, but no longer changes live prices.
// Enable automated writes only after a verified model/trim mapping and review flow.
function syncToyotaPrices() {
  console.info('Automatic price writes disabled in Phase 1. Review official price list manually.');
  return {status:'review_required',source:'https://www.toyota.co.th/pricelist'};
}
function readTableSheet_(sheet) {
  if (!sheet) return [];
  var rows = sheet.getDataRange().getValues();
  if (rows.length < 2) return [];
  var headers = rows[0], out = [];
  for (var i=1;i<rows.length;i++) {
    if (rows[i].join('').trim()==='') continue;
    var obj = {};
    for (var j=0;j<headers.length;j++) {
      var key = String(headers[j]).trim();
      if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      var val=rows[i][j];
      if (val instanceof Date) val=Utilities.formatDate(val,Session.getScriptTimeZone(),'yyyy-MM-dd');
      obj[key]=val;
    }
    out.push(obj);
  }
  return out;
}
function readKeyValueSheet_(sheet) {
  if (!sheet) return {};
  var rows=sheet.getDataRange().getValues(), obj={};
  for(var i=1;i<rows.length;i++){
    var k=String(rows[i][0]||'').trim();
    if(k && ['__proto__','constructor','prototype'].indexOf(k)<0) obj[k]=rows[i][1];
  }
  return obj;
}
