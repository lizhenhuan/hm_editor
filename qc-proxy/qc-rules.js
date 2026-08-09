/**
 * QC Rule Engine — rule-based quality control for medical records.
 * Returns problems in hmEditor's expected format.
 *
 * Uses Chinese national health data element codes (DE##.##.###.##) as
 * emrAttributeCode so the editor's intWarnPanel can match problems to
 * structured DOM elements (span[data-hm-code="..."]).
 */

// ============================================================
// DE Code Mapping (WS363 / WS364 standard codes)
// ============================================================
var DE_CODES = {
    CHIEF_COMPLAINT:   'DE04.01.119.00',      // 主诉
    PRESENT_ILLNESS:   'DE02.10.071.00',      // 现病史
    PAST_HISTORY:      'DE02.10.099.00',      // 既往史
    ALLERGY_HISTORY:   'DE99.09.000.80',      // 过敏史
    ALLERGY_DRUG:      'DE02.10.022.00',      // 过敏药物
    PERSONAL_HISTORY:  'DE02.10.097.00',      // 个人史
    FAMILY_HISTORY:    'DE02.10.103.00',      // 家族史
    TEMPERATURE:       'DE04.10.186.00',      // 体温
    PULSE:             'DE04.10.118.00',      // 脉搏
    RESPIRATION:       'DE04.10.081.00',      // 呼吸频率
    SYSTOLIC_BP:       'DE04.10.174.00',      // 收缩压
    DIASTOLIC_BP:      'DE04.10.176.00',      // 舒张压
    AUXILIARY_EXAM:    'DE04.30.009.00',      // 辅助检查结果
    PRELIM_DIAG:       'DE05.01.025.00',      // 初步诊断-西医诊断名称
    DOCTOR_SIGNATURE:  'DE02.01.039.00.178',  // 医师签名
    PHYSICAL_EXAM:     'DE04.10.258.00',      // 体格检查
    SPECIALTY_EXAM:    'DE08.10.061.00',      // 专科情况
};

// ============================================================
// Main entry point
// ============================================================

/**
 * Run QC rules against the maysonBean payload from hmEditor.
 * @param {Object} maysonBean - The request body sent by hmEditor
 * @returns {Object} Response body with progerssProblemList (note: typo matches hmEditor code)
 */
function runQcRules(maysonBean) {
    var progressNotes = maysonBean.progressNoteList || [];
    var problems = [];

    progressNotes.forEach(function(note, noteIdx) {
        var html = note.progressMessage || '';
        var textPlain = stripHtml(html);
        var progressName = note.progressTitleName || note.progressTypeName || '病历记录';
        var progressGuid = note.progressGuid || ('prog_' + noteIdx);

        // Parse structured fields from the editor HTML
        var fields = parseFieldsByCode(html);

        // Rule 1: Chief complaint length (主诉不超过20字)
        checkChiefComplaint(textPlain, fields, progressName, progressGuid, problems);

        // Rule 2: Present illness length (现病史不少于100字)
        checkPresentIllness(textPlain, fields, progressName, progressGuid, problems);

        // Rule 3: Allergy history (过敏史必填)
        checkAllergyHistory(textPlain, fields, progressName, progressGuid, problems);

        // Rule 4: Vital signs completeness (生命体征)
        checkVitalSigns(textPlain, fields, progressName, progressGuid, problems);

        // Rule 5: ICD-10 diagnosis code
        checkDiagnosisCode(textPlain, fields, progressName, progressGuid, problems);

        // Rule 6: Doctor signature
        checkSignature(note, fields, progressName, progressGuid, problems);

        // Rule 7: Timeliness — record time vs admission time
        checkTimeliness(note, maysonBean, progressName, progressGuid, problems);

        // Rule 8: Auxiliary exams mention
        checkAuxiliaryExam(textPlain, fields, progressName, progressGuid, problems);
    });

    // Group problems by progress note
    var progressMap = {};
    problems.forEach(function(p) {
        var key = p._progressGuid;
        if (!progressMap[key]) {
            progressMap[key] = {
                emrProgressNumber: key,
                emrProgressName: p._progressName,
                problemList: []
            };
        }
        delete p._progressGuid;
        delete p._progressName;
        progressMap[key].problemList.push(p);
    });

    var progerssProblemList = Object.values(progressMap);

    return {
        progerssProblemList: progerssProblemList,
        messageList: [],
        patientInfo: {
            recordId: maysonBean.serialNumber || 'local-record',
            customerId: maysonBean.userGuid || 'local-patient',
            doctorGuid: maysonBean.doctorGuid || ''
        }
    };
}

// ============================================================
// HTML Parsing — extract data-hm-code fields and their text
// ============================================================

/**
 * Parse the editor HTML to extract structured fields.
 * Returns a map: { "DE04.01.119.00": { code: "...", name: "主诉", text: "..." }, ... }
 */
function parseFieldsByCode(html) {
    var fields = {};
    if (!html) return fields;

    // Match spans with data-hm-code and data-hm-name attributes
    // The editor uses: <span data-hm-code="DE04.01.119.00" data-hm-name="主诉" ...>
    var spanRegex = /<span[^>]*data-hm-code="([^"]+)"[^>]*data-hm-name="([^"]*)"[^>]*>([\s\S]*?)<\/span>/gi;
    var match;
    while ((match = spanRegex.exec(html)) !== null) {
        var code = match[1];
        var name = match[2];
        var innerHtml = match[3];
        var text = stripHtml(innerHtml).trim();
        fields[code] = { code: code, name: name, text: text };
    }

    // Also try reversed attribute order (data-hm-name before data-hm-code)
    var spanRegex2 = /<span[^>]*data-hm-name="([^"]*)"[^>]*data-hm-code="([^"]+)"[^>]*>([\s\S]*?)<\/span>/gi;
    while ((match = spanRegex2.exec(html)) !== null) {
        var name = match[1];
        var code = match[2];
        var innerHtml = match[3];
        var text = stripHtml(innerHtml).trim();
        if (!fields[code]) {
            fields[code] = { code: code, name: name, text: text };
        }
    }

    return fields;
}

// ============================================================
// Helper: strip HTML tags
// ============================================================
function stripHtml(html) {
    return String(html || '')
        .replace(/<[^>]*>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&ZeroWidthSpace;/g, '')
        .replace(/&#8203;/g, '')
        .replace(/[\u200B\uFEFF]/g, '')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .trim();
}

// ============================================================
// Helper: create problem object
// ============================================================

function makeProblem(ruleCode, name, type, severity, details, reason, attrCode, attrName, surroundingText) {
    return {
        ruleCode: ruleCode,
        name: name,
        type: type, // 1=error, 2=missing, 3=not written
        severityLevel: severity, // 1=critical, 2=major, 3=minor
        detailsInfo: details,
        reason: reason,
        ruleInfo: { code: ruleCode },
        supportAi: 1,
        supportBackfill: 2,
        aiAgentInfo: {
            agentCode: 'QC-AI-001',
            agentId: 1,
            agentName: '本地质控AI',
            agentInputParams: {}
        },
        sources: [{
            cdssProgressId: '',
            cdssProgressType: '',
            cdssAttributeId: '',
            emrProgressNumber: '',
            emrProgressName: '',
            emrAttributeCode: attrCode || ruleCode,
            emrAttributeName: attrName || name,
            surroundingText: surroundingText || '',
            backfillContents: ''
        }]
    };
}

// ============================================================
// QC Rules
// ============================================================

function checkChiefComplaint(text, fields, progressName, guid, problems) {
    var field = fields[DE_CODES.CHIEF_COMPLAINT];
    var complaint = field ? field.text : '';

    // Fallback: try regex on plain text — stop at next section marker
    if (!complaint) {
        var match = text.match(/主诉[:：]\s*([\s\S]+?)(?=现病史|既往史|个人史|家族史|过敏史|体格检查|辅助检查|初步诊断|出院诊断|专科检查|医师签名|$)/);
        if (match) complaint = match[1].replace(/[\u200B\uFEFF]/g, '').trim();
    }

    if (complaint && complaint.length > 20) {
        problems.push(Object.assign(
            makeProblem('QC-C01', '主诉超长', 1, 3,
                '主诉"' + complaint.substring(0, 30) + '..."超过20字（当前' + complaint.length + '字）',
                '主诉应简明扼要，一般不超过20个字',
                DE_CODES.CHIEF_COMPLAINT, '主诉',
                complaint),
            { _progressGuid: guid, _progressName: progressName }
        ));
    }
}

function checkPresentIllness(text, fields, progressName, guid, problems) {
    var field = fields[DE_CODES.PRESENT_ILLNESS];
    var illness = field ? field.text : '';

    // Fallback: try regex on plain text
    if (!illness) {
        var match = text.match(/现病史[:：]([\s\S]*?)(?=既往史|个人史|家族史|过敏史|体格检查|辅助检查|$)/);
        if (match) illness = match[1].trim();
    }

    if (illness && illness.length > 0 && illness.length < 100) {
        problems.push(Object.assign(
            makeProblem('QC-C02', '现病史过短', 1, 2,
                '现病史仅' + illness.length + '字，应不少于100字',
                '现病史应详细描述起病情况、主要症状特点、病情发展与演变、伴随症状、诊疗经过',
                DE_CODES.PRESENT_ILLNESS, '现病史',
                illness),
            { _progressGuid: guid, _progressName: progressName }
        ));
    }
}

function checkAllergyHistory(text, fields, progressName, guid, problems) {
    var field = fields[DE_CODES.ALLERGY_HISTORY];
    var allergyText = field ? field.text : '';

    // If the field exists but is empty, or field doesn't exist
    var hasAllergy = /过敏史|否认.*过敏|无.*过敏|药物过敏|无/i.test(allergyText);
    if (!hasAllergy) {
        // Also check full text as fallback
        var hasInFullText = /过敏史|否认.*过敏|无.*过敏|药物过敏/i.test(text);
        if (!hasInFullText) {
            problems.push(Object.assign(
                makeProblem('QC-C03', '缺过敏史', 2, 1,
                    '病历中未记录药物过敏史',
                    '药物过敏史是必填项，无过敏者须注明"否认药物过敏史"',
                    DE_CODES.ALLERGY_HISTORY, '过敏史',
                    ''),
                { _progressGuid: guid, _progressName: progressName }
            ));
        }
    }
}

function checkVitalSigns(text, fields, progressName, guid, problems) {
    var tempField = fields[DE_CODES.TEMPERATURE];
    var tempText = tempField ? tempField.text : '';

    var hasTemp = /\d/.test(tempText) || /T[:：]\s*\d/.test(text) || /体温[:：]\s*\d/.test(text);
    if (!hasTemp) {
        problems.push(Object.assign(
            makeProblem('QC-C04', '缺体温', 2, 1,
                '生命体征中缺少体温记录',
                '体温是必填的生命体征项目',
                DE_CODES.TEMPERATURE, '体温',
                ''),
            { _progressGuid: guid, _progressName: progressName }
        ));
    }
}

function checkDiagnosisCode(text, fields, progressName, guid, problems) {
    var diagField = fields[DE_CODES.PRELIM_DIAG];
    var diagText = diagField ? diagField.text : text;

    var hasDiagnosis = /诊断[:：]|初步诊断|出院诊断/.test(text) || (diagField && diagText);
    var hasIcd = /[A-Z]\d{2}\.?\d?/.test(diagText) || /[A-Z]\d{2}\.?\d?/.test(text);
    if (hasDiagnosis && !hasIcd) {
        problems.push(Object.assign(
            makeProblem('QC-C06', '缺ICD-10编码', 2, 2,
                '诊断缺少ICD-10编码',
                '诊断应附ICD-10编码，如：急性阑尾炎 K35.9',
                DE_CODES.PRELIM_DIAG, '初步诊断-西医诊断名称',
                ''),
            { _progressGuid: guid, _progressName: progressName }
        ));
    }
}

function checkSignature(note, fields, progressName, guid, problems) {
    var doctorName = note.doctorName || '';
    var html = note.progressMessage || '';
    if (doctorName && html.indexOf(doctorName) === -1) {
        problems.push(Object.assign(
            makeProblem('QC-C08', '缺医生签名', 2, 2,
                '病历记录中缺少医生签名（' + doctorName + '）',
                '病历记录必须由经治医生签名',
                DE_CODES.DOCTOR_SIGNATURE, '医师签名',
                ''),
            { _progressGuid: guid, _progressName: progressName }
        ));
    }
}

function checkTimeliness(note, maysonBean, progressName, guid, problems) {
    if (!note.recordTime || !maysonBean.admissionTime) return;

    var recordTime = new Date(note.recordTime);
    var admissionTime = new Date(String(maysonBean.admissionTime).replace(/-/g, '/'));

    if (isNaN(recordTime.getTime()) || isNaN(admissionTime.getTime())) return;

    var diffHours = (recordTime - admissionTime) / (1000 * 60 * 60);
    var progressType = note.progressType;

    // QC-T02: First progress note within 8h
    if (progressType === 2 && diffHours > 8) {
        problems.push(Object.assign(
            makeProblem('QC-T02', '首次病程记录超时', 1, 1,
                '首次病程记录在入院后' + Math.round(diffHours) + '小时完成（要求8小时内）',
                '首次病程记录应在入院后8小时内完成',
                '', '',
                ''),
            { _progressGuid: guid, _progressName: progressName }
        ));
    }

    // QC-T01: Admission record within 24h
    if (progressType === 1 && diffHours > 24) {
        problems.push(Object.assign(
            makeProblem('QC-T01', '入院记录超时', 1, 1,
                '入院记录在入院后' + Math.round(diffHours) + '小时完成（要求24小时内）',
                '入院记录应在入院后24小时内完成',
                '', '',
                ''),
            { _progressGuid: guid, _progressName: progressName }
        ));
    }
}

function checkAuxiliaryExam(text, fields, progressName, guid, problems) {
    var examField = fields[DE_CODES.AUXILIARY_EXAM];
    var examText = examField ? examField.text : '';

    var hasExam = /辅助检查|血常规|心电图|CT|MRI|B超|X光|生化/.test(examText) ||
                  /辅助检查|血常规|心电图|CT|MRI|B超|X光|生化/.test(text);
    if (!hasExam) {
        problems.push(Object.assign(
            makeProblem('QC-C05', '缺辅助检查', 2, 2,
                '病历中未记录辅助检查结果',
                '应记录相关辅助检查结果',
                DE_CODES.AUXILIARY_EXAM, '辅助检查结果',
                ''),
            { _progressGuid: guid, _progressName: progressName }
        ));
    }
}

module.exports = { runQcRules: runQcRules };
