package com.hm.emr.dto;

import com.hm.emr.entity.EmrDocument;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.util.ArrayList;
import java.util.Date;
import java.util.List;

/**
 * Response DTO — matches hmEditor's setDocContent() input format.
 *
 * setDocContent accepts:
 * [{ code, docTplName, docContent, data: [{ keyCode, keyValue }] }]
 */
public class DocResponse {

    private String code;
    private String docTplName;
    private String docContent;
    private List<DataElementDto> data;
    private String updatedAt;

    public static class DataElementDto {
        private String keyCode;
        private Object keyValue;

        public DataElementDto() {}
        public DataElementDto(String keyCode, Object keyValue) {
            this.keyCode = keyCode;
            this.keyValue = keyValue;
        }

        public String getKeyCode() { return keyCode; }
        public void setKeyCode(String keyCode) { this.keyCode = keyCode; }
        public Object getKeyValue() { return keyValue; }
        public void setKeyValue(Object keyValue) { this.keyValue = keyValue; }
    }

    // Convert entity to response format for setDocContent
    public static List<DocResponse> fromEntity(EmrDocument doc) {
        List<DocResponse> list = new ArrayList<>();
        DocResponse resp = new DocResponse();
        resp.code = doc.getDocCode();
        resp.docTplName = doc.getDocName();
        // Use docHtml if available (current editor state), otherwise fall back to docContent
        resp.docContent = doc.getDocHtml() != null ? doc.getDocHtml() : doc.getDocContent();
        resp.data = parseDataElements(doc.getDocData());
        resp.updatedAt = doc.getUpdatedAt() != null ? doc.getUpdatedAt().toString() : null;
        list.add(resp);
        return list;
    }

    public static List<DocResponse> fromEntities(List<EmrDocument> docs) {
        List<DocResponse> result = new ArrayList<>();
        for (EmrDocument doc : docs) {
            result.addAll(fromEntity(doc));
        }
        return result;
    }

    @SuppressWarnings("unchecked")
    private static List<DataElementDto> parseDataElements(String jsonData) {
        if (jsonData == null || jsonData.isEmpty()) {
            return new ArrayList<>();
        }
        try {
            ObjectMapper mapper = new ObjectMapper();
            List<JsonNode> nodes = mapper.readValue(jsonData,
                    mapper.getTypeFactory().constructCollectionType(List.class, JsonNode.class));
            List<DataElementDto> result = new ArrayList<>();
            for (JsonNode node : nodes) {
                String keyCode = node.has("keyCode") ? node.get("keyCode").asText() : "";
                Object keyValue = node.has("keyValue") ?
                        mapper.treeToValue(node.get("keyValue"), Object.class) : null;
                result.add(new DataElementDto(keyCode, keyValue));
            }
            return result;
        } catch (Exception e) {
            return new ArrayList<>();
        }
    }

    // Getters and Setters
    public String getCode() { return code; }
    public void setCode(String code) { this.code = code; }

    public String getDocTplName() { return docTplName; }
    public void setDocTplName(String docTplName) { this.docTplName = docTplName; }

    public String getDocContent() { return docContent; }
    public void setDocContent(String docContent) { this.docContent = docContent; }

    public List<DataElementDto> getData() { return data; }
    public void setData(List<DataElementDto> data) { this.data = data; }

    public String getUpdatedAt() { return updatedAt; }
    public void setUpdatedAt(String updatedAt) { this.updatedAt = updatedAt; }
}
