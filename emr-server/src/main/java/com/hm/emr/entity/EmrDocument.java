package com.hm.emr.entity;

import javax.persistence.*;
import java.util.Date;

@Entity
@Table(name = "emr_document")
public class EmrDocument {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "doc_code", nullable = false, unique = true, length = 200)
    private String docCode;

    @Column(name = "doc_name", length = 200)
    private String docName;

    @Column(name = "doc_content", columnDefinition = "LONGTEXT")
    private String docContent;

    @Column(name = "doc_html", columnDefinition = "LONGTEXT")
    private String docHtml;

    @Column(name = "doc_text", columnDefinition = "LONGTEXT")
    private String docText;

    @Column(name = "doc_data", columnDefinition = "JSON")
    private String docData;

    @Column(name = "serial_number", length = 100)
    private String serialNumber;

    @Column(name = "patient_name", length = 100)
    private String patientName;

    @Column(name = "created_at")
    @Temporal(TemporalType.TIMESTAMP)
    private Date createdAt;

    @Column(name = "updated_at")
    @Temporal(TemporalType.TIMESTAMP)
    private Date updatedAt;

    @PrePersist
    protected void onCreate() {
        createdAt = new Date();
        updatedAt = new Date();
    }

    @PreUpdate
    protected void onUpdate() {
        updatedAt = new Date();
    }

    // Getters and Setters
    public Long getId() { return id; }
    public void setId(Long id) { this.id = id; }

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

    public Date getCreatedAt() { return createdAt; }
    public void setCreatedAt(Date createdAt) { this.createdAt = createdAt; }

    public Date getUpdatedAt() { return updatedAt; }
    public void setUpdatedAt(Date updatedAt) { this.updatedAt = updatedAt; }
}
