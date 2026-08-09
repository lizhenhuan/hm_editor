package com.hm.emr.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.hm.emr.dto.SaveDocRequest;
import com.hm.emr.entity.EmrDocument;
import com.hm.emr.repository.EmrDocumentRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

@Service
public class EmrService {

    private static final Logger log = LoggerFactory.getLogger(EmrService.class);

    @Autowired
    private EmrDocumentRepository repository;

    @Autowired
    private ObjectMapper objectMapper;

    /**
     * Save or update a document. If docCode already exists, update it.
     * Supports both single-document and multi-document (array) save formats.
     */
    @Transactional
    public List<EmrDocument> saveDocuments(SaveDocRequest request) {
        List<EmrDocument> saved = new ArrayList<>();

        // If documents array is provided, save each one
        if (request.getDocuments() != null && !request.getDocuments().isEmpty()) {
            for (SaveDocRequest.DocItem item : request.getDocuments()) {
                EmrDocument doc = saveOrUpdate(
                        item.getCode(),
                        item.getDocTplName(),
                        item.getDocContent(),
                        item.getHtml(),
                        item.getText(),
                        toJson(item.getData()),
                        request.getSerialNumber(),
                        request.getPatientName()
                );
                saved.add(doc);
            }
        } else {
            // Single document save
            EmrDocument doc = saveOrUpdate(
                    request.getDocCode(),
                    request.getDocName(),
                    request.getDocContent(),
                    request.getDocHtml(),
                    request.getDocText(),
                    request.getDocData(),
                    request.getSerialNumber(),
                    request.getPatientName()
            );
            saved.add(doc);
        }

        return saved;
    }

    private EmrDocument saveOrUpdate(String code, String name, String content,
                                     String html, String text, String data,
                                     String serialNumber, String patientName) {
        Optional<EmrDocument> existing = repository.findByDocCode(code);
        EmrDocument doc;

        if (existing.isPresent()) {
            doc = existing.get();
            log.debug("Updating existing document: {}", code);
        } else {
            doc = new EmrDocument();
            doc.setDocCode(code);
            log.debug("Creating new document: {}", code);
        }

        if (name != null) doc.setDocName(name);
        // Always update docContent with html if html is provided (html is the current editor state)
        if (html != null && !html.isEmpty()) {
            doc.setDocHtml(html);
        }
        // docContent is the original template HTML — keep it for reference
        if (content != null && !content.isEmpty()) {
            doc.setDocContent(content);
        }
        if (text != null) doc.setDocText(text);
        if (data != null) doc.setDocData(data);
        if (serialNumber != null) doc.setSerialNumber(serialNumber);
        if (patientName != null) doc.setPatientName(patientName);

        return repository.save(doc);
    }

    /**
     * Get a document by its code.
     */
    public Optional<EmrDocument> getDocument(String docCode) {
        return repository.findByDocCode(docCode);
    }

    /**
     * List all documents, optionally filtered by serialNumber.
     */
    public List<EmrDocument> listDocuments(String serialNumber) {
        if (serialNumber != null && !serialNumber.isEmpty()) {
            return repository.findBySerialNumberOrderByUpdatedAtDesc(serialNumber);
        }
        return repository.findAll();
    }

    /**
     * Delete a document by code.
     */
    @Transactional
    public boolean deleteDocument(String docCode) {
        if (repository.existsByDocCode(docCode)) {
            repository.deleteByDocCode(docCode);
            return true;
        }
        return false;
    }

    private String toJson(Object obj) {
        if (obj == null) return null;
        try {
            return objectMapper.writeValueAsString(obj);
        } catch (Exception e) {
            log.warn("Failed to serialize data elements: {}", e.getMessage());
            return null;
        }
    }
}
