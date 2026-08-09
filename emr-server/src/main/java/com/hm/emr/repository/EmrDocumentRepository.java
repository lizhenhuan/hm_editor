package com.hm.emr.repository;

import com.hm.emr.entity.EmrDocument;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

@Repository
public interface EmrDocumentRepository extends JpaRepository<EmrDocument, Long> {

    Optional<EmrDocument> findByDocCode(String docCode);

    List<EmrDocument> findBySerialNumberOrderByUpdatedAtDesc(String serialNumber);

    boolean existsByDocCode(String docCode);

    void deleteByDocCode(String docCode);
}
