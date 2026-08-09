package com.hm.emr.dto;

import java.util.List;

/**
 * Save document request — matches hmEditor's getDocContent() output format.
 *
 * The frontend calls editor.getDocContent(code) which returns:
 * [{ code, data, html, text }]
 *
 * This DTO wraps that into a save request.
 */
public class SaveDocRequest {

    private String docCode;
    private String docName;
    private String docContent;   // original template HTML
    private String docHtml;      // current editor HTML
    private String docText;      // plain text extraction
    private String docData;      // JSON string of data elements array
    private String serialNumber;
    private String patientName;

    // Also support the array format from getDocContent
    private List<DocItem> documents;

    public static class DocItem {
        private String code;
        private String docTplName;
        private String docContent;
        private String html;
        private String text;
        private List<DataElement> data;

        // Getters and Setters
        public String getCode() { return code; }
        public void setCode(String code) { this.code = code; }
        public String getDocTplName() { return docTplName; }
        public void setDocTplName(String docTplName) { this.docTplName = docTplName; }
        public String getDocContent() { return docContent; }
        public void setDocContent(String docContent) { this.docContent = docContent; }
        public String getHtml() { return html; }
        public void setHtml(String html) { this.html = html; }
        public String getText() { return text; }
        public void setText(String text) { this.text = text; }
        public List<DataElement> getData() { return data; }
        public void setData(List<DataElement> data) { this.data = data; }
    }

    public static class DataElement {
        private String keyCode;
        private Object keyValue;
        private String keyId;
        private String keyName;

        public String getKeyCode() { return keyCode; }
        public void setKeyCode(String keyCode) { this.keyCode = keyCode; }
        public Object getKeyValue() { return keyValue; }
        public void setKeyValue(Object keyValue) { this.keyValue = keyValue; }
        public String getKeyId() { return keyId; }
        public void setKeyId(String keyId) { this.keyId = keyId; }
        public String getKeyName() { return keyName; }
        public void setKeyName(String keyName) { this.keyName = keyName; }
    }

    // Getters and Setters
    public String getDocCode() { return docCode; }
    public void setDocCode(String docCode) { this.docCode = docCode; }

    public String getDocName() { return docName; }
    public void setDocName(String docName) { this.docName = docName; }

    public String getDocContent() { return docContent; }
    public void setDocContent(String docContent) { this.docContent = docContent; }

    public String getDocHtml() { return docHtml; }
    public void setDocHtml(String docHtml) { this.docHtml = docHtml; }

    public String getDocText() { return docText; }
    public void setDocText(String docText) { this.docText = docText; }

    public String getDocData() { return docData; }
    public void setDocData(String docData) { this.docData = docData; }

    public String getSerialNumber() { return serialNumber; }
    public void setSerialNumber(String serialNumber) { this.serialNumber = serialNumber; }

    public String getPatientName() { return patientName; }
    public void setPatientName(String patientName) { this.patientName = patientName; }

    public List<DocItem> getDocuments() { return documents; }
    public void setDocuments(List<DocItem> documents) { this.documents = documents; }
}
