package com.hm.emr.controller;

import com.hm.emr.dto.DocResponse;
import com.hm.emr.dto.SaveDocRequest;
import com.hm.emr.entity.EmrDocument;
import com.hm.emr.service.EmrService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.stream.Collectors;

@RestController
@RequestMapping("/api/emr")
public class EmrController {

    private static final Logger log = LoggerFactory.getLogger(EmrController.class);

    @Autowired
    private EmrService emrService;

    /**
     * Save or update document(s).
     * Accepts both single-doc and multi-doc formats from hmEditor.
     *
     * Example (single doc from getDocContent):
     * POST /api/emr/save
     * {
     *   "documents": [{
     *     "code": "DOC_001",
     *     "docTplName": "入院记录",
     *     "docContent": "<body>...original template HTML...</body>",
     *     "html": "<body>...current editor HTML...</body>",
     *     "text": "...plain text...",
     *     "data": [{ "keyCode": "DE04.01.119.00", "keyValue": "腹痛3天" }]
     *   }],
     *   "serialNumber": "S001",
     *   "patientName": "张三"
     * }
     */
    @PostMapping("/save")
    public ResponseEntity<Map<String, Object>> save(@RequestBody SaveDocRequest request) {
        log.info("Save request received for docCode: {}", request.getDocCode());

        List<EmrDocument> saved = emrService.saveDocuments(request);

        List<Map<String, Object>> docs = saved.stream().map(doc -> {
            Map<String, Object> m = new HashMap<>();
            m.put("docCode", doc.getDocCode());
            m.put("docName", doc.getDocName());
            m.put("updatedAt", doc.getUpdatedAt());
            return m;
        }).collect(Collectors.toList());

        Map<String, Object> result = new HashMap<>();
        result.put("code", 200);
        result.put("message", "保存成功");
        result.put("documents", docs);

        return ResponseEntity.ok(result);
    }

    /**
     * Get a document by code — returns setDocContent-compatible format.
     * GET /api/emr/DOC_001
     *
     * Response: [{ code, docTplName, docContent, data }]
     */
    @GetMapping("/{docCode}")
    public ResponseEntity<Map<String, Object>> getDocument(@PathVariable String docCode) {
        log.info("Get document: {}", docCode);

        Optional<EmrDocument> docOpt = emrService.getDocument(docCode);
        if (!docOpt.isPresent()) {
            Map<String, Object> err = new HashMap<>();
            err.put("code", 404);
            err.put("message", "文档不存在: " + docCode);
            return ResponseEntity.status(404).body(err);
        }

        Map<String, Object> result = new HashMap<>();
        result.put("code", 200);
        result.put("body", DocResponse.fromEntity(docOpt.get()));
        return ResponseEntity.ok(result);
    }

    /**
     * List all saved documents.
     * GET /api/emr/list?serialNumber=S001
     *
     * Response: [{ docCode, docName, patientName, updatedAt }]
     */
    @GetMapping("/list")
    public ResponseEntity<Map<String, Object>> list(
            @RequestParam(required = false) String serialNumber) {
        log.info("List documents, serialNumber: {}", serialNumber);

        List<EmrDocument> docs = emrService.listDocuments(serialNumber);

        List<Map<String, Object>> items = docs.stream().map(doc -> {
            Map<String, Object> m = new HashMap<>();
            m.put("docCode", doc.getDocCode());
            m.put("docName", doc.getDocName());
            m.put("patientName", doc.getPatientName());
            m.put("serialNumber", doc.getSerialNumber());
            m.put("updatedAt", doc.getUpdatedAt());
            m.put("createdAt", doc.getCreatedAt());
            return m;
        }).collect(Collectors.toList());

        Map<String, Object> result = new HashMap<>();
        result.put("code", 200);
        result.put("body", items);
        return ResponseEntity.ok(result);
    }

    /**
     * Delete a document by code.
     * DELETE /api/emr/DOC_001
     */
    @DeleteMapping("/{docCode}")
    public ResponseEntity<Map<String, Object>> delete(@PathVariable String docCode) {
        log.info("Delete document: {}", docCode);

        boolean deleted = emrService.deleteDocument(docCode);
        Map<String, Object> result = new HashMap<>();
        result.put("code", deleted ? 200 : 404);
        result.put("message", deleted ? "删除成功" : "文档不存在");
        return ResponseEntity.ok(result);
    }

    /**
     * Health check
     */
    @GetMapping("/health")
    public ResponseEntity<Map<String, Object>> health() {
        Map<String, Object> result = new HashMap<>();
        result.put("status", "ok");
        result.put("service", "emr-server");
        result.put("port", 3073);
        return ResponseEntity.ok(result);
    }
}
