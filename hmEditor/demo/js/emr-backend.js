/**
 * EMR Backend Integration
 * Connects hmEditor demo to the local EMR persistence server (port 3073).
 * - Adds "保存病历" button to save document content to MySQL
 * - Hooks into document tree to load saved versions from backend
 * - Adds "已保存病历" list in the left panel
 */
(function ($) {
    'use strict';

    var EMR_SERVER = 'http://127.0.0.1:3073';
    var SAVE_BTN_ID = 'btnEmrSave';
    var SAVED_LIST_BTN_ID = 'btnEmrSavedList';

    // ============================================================
    // Wait for DOM and tab-demo to be ready
    // ============================================================
    $(document).ready(function () {
        // Add floating save button (always visible)
        addFloatingSaveButton();

        // Add buttons to toolbar
        addToolbarButtons();

        // Add saved documents section to left panel
        addSavedDocsPanel();

        // Hook into document loading — intercept onNodeClick
        hookDocumentLoading();

        console.log('[EMR] emr-backend.js initialized');
    });

    // ============================================================
    // Floating save button — always visible in bottom-right corner
    // ============================================================
    function addFloatingSaveButton() {
        $('body').append(
            '<div id="emrFloatingSave" style="position:fixed;bottom:30px;right:30px;z-index:99999;">' +
            '<button id="' + SAVE_BTN_ID + '_float" type="button" ' +
            'style="width:56px;height:56px;border-radius:50%;background:#4CAF50;color:#fff;border:none;box-shadow:0 4px 8px rgba(0,0,0,0.3);cursor:pointer;font-size:24px;title="保存病历">💾</button>' +
            '</div>'
        );
        $('#' + SAVE_BTN_ID + '_float').on('click', handleSave);
    }

    // ============================================================
    // Add toolbar buttons
    // ============================================================
    function addToolbarButtons() {
        // Try right-btn-container first (more visible), fallback to centerBtnRow1
        var $container = $('.right-btn-container');
        if ($container.length === 0) {
            $container = $('#centerBtnRow1');
        }
        if ($container.length === 0) return;

        // Prepend so save button appears before existing buttons in right container
        $container.prepend(
            '<button id="' + SAVED_LIST_BTN_ID + '" type="button" class="btn-success" style="margin-left:4px;">已保存列表</button>'
        );
        $container.prepend(
            '<button id="' + SAVE_BTN_ID + '" type="button" class="btn-success" style="background:#4CAF50;color:#fff;border-color:#4CAF50;margin-left:4px;font-weight:bold;">💾 保存病历</button>'
        );

        // Save button handler
        $('#' + SAVE_BTN_ID).on('click', handleSave);

        // Saved list button handler
        $('#' + SAVED_LIST_BTN_ID).on('click', function () {
            refreshSavedDocsPanel();
            $('#emrSavedPanel').toggle();
        });

        console.log('[EMR] Toolbar buttons added to', $container.attr('class') || $container.attr('id'));
    }

    // ============================================================
    // Add saved documents panel to the left sidebar
    // ============================================================
    function addSavedDocsPanel() {
        var $leftPanel = $('.left-panel');
        if ($leftPanel.length === 0) return;

        $leftPanel.append(
            '<div id="emrSavedPanel" class="emr-saved-panel" style="display:none;padding:10px;border-top:1px solid #e0e0e0;max-height:300px;overflow-y:auto;">' +
            '<div style="font-weight:bold;margin-bottom:8px;">已保存病历</div>' +
            '<div id="emrSavedList"></div>' +
            '</div>'
        );
    }

    // ============================================================
    // Refresh the saved documents panel
    // ============================================================
    function refreshSavedDocsPanel() {
        $.ajax({
            url: EMR_SERVER + '/api/emr/list',
            method: 'GET',
            success: function (res) {
                if (res.code !== 200) return;
                var items = res.body || [];
                var $list = $('#emrSavedList');
                $list.empty();

                if (items.length === 0) {
                    $list.html('<div style="color:#999;padding:8px;">暂无已保存的病历</div>');
                    return;
                }

                items.forEach(function (item) {
                    var time = item.updatedAt ? new Date(item.updatedAt).toLocaleString('zh-CN') : '';
                    var $item = $(
                        '<div class="emr-saved-item" data-code="' + item.docCode + '" ' +
                        'style="padding:8px;border:1px solid #eee;margin-bottom:4px;cursor:pointer;border-radius:4px;">' +
                        '<div style="font-weight:500;">' + (item.docName || item.docCode) + '</div>' +
                        '<div style="font-size:11px;color:#999;">' + time + '</div>' +
                        '</div>'
                    );

                    $item.on('click', function () {
                        loadSavedDocument(item.docCode);
                    });

                    // Add delete button
                    var $del = $(
                        '<span style="float:right;color:#f44336;cursor:pointer;font-size:12px;">删除</span>'
                    );
                    $del.on('click', function (e) {
                        e.stopPropagation();
                        deleteDocument(item.docCode);
                    });
                    $item.find('div:first').append($del);

                    $list.append($item);
                });
            },
            error: function () {
                $('#emrSavedList').html('<div style="color:#f44336;">加载失败，请检查后台服务</div>');
            }
        });
    }

    // ============================================================
    // Handle save button click
    // ============================================================
    async function handleSave() {
        try {
            var editor = await window.tabManager.getCurrentEditor();
            if (!editor) {
                alert('请先打开一个文档');
                return;
            }

            // Get full document content from editor
            var docContent = await editor.getDocContent('');
            if (!docContent || docContent.length === 0) {
                alert('当前没有可保存的文档内容');
                return;
            }

            // Build save request
            var documents = docContent.map(function (item) {
                return {
                    code: item.code,
                    docTplName: item.docTplName || getCurrentDocName(item.code),
                    docContent: item.html || '',
                    html: item.html || '',
                    text: item.text || '',
                    data: item.data || []
                };
            });

            var serialNumber = $('#' + (window.tabManager.currentTabId || '')).data('serial-number') || '';

            var requestBody = {
                documents: documents,
                serialNumber: serialNumber,
                patientName: ''
            };

            // Show saving indicator
            var $btn = $('#' + SAVE_BTN_ID);
            var originalText = $btn.text();
            $btn.text('保存中...').prop('disabled', true);

            $.ajax({
                url: EMR_SERVER + '/api/emr/save',
                method: 'POST',
                contentType: 'application/json',
                data: JSON.stringify(requestBody),
                success: function (res) {
                    if (res.code === 200) {
                        $btn.text('已保存').css('background', '#2196F3');
                        setTimeout(function () {
                            $btn.text(originalText).css('background', '#4CAF50').prop('disabled', false);
                        }, 2000);
                        console.log('[EMR] 病历保存成功:', res);
                    } else {
                        alert('保存失败: ' + (res.message || '未知错误'));
                        $btn.text(originalText).prop('disabled', false);
                    }
                },
                error: function (xhr) {
                    alert('保存失败: ' + (xhr.responseText || '服务器错误'));
                    $btn.text(originalText).prop('disabled', false);
                }
            });
        } catch (e) {
            console.error('[EMR] Save error:', e);
            alert('保存出错: ' + e.message);
            $('#' + SAVE_BTN_ID).prop('disabled', false).text('保存病历');
        }
    }

    // ============================================================
    // Get current document name from tab title or tree
    // ============================================================
    function getCurrentDocName(code) {
        if (window.tabManager && window.tabManager.currentTabId) {
            var tab = window.tabManager.editors[window.tabManager.currentTabId];
            if (tab && tab.title) return tab.title;
        }
        return code || '未命名文档';
    }

    // ============================================================
    // Load a saved document from backend
    // ============================================================
    async function loadSavedDocument(docCode) {
        console.log('[EMR] Loading saved document:', docCode);

        $.ajax({
            url: EMR_SERVER + '/api/emr/' + docCode,
            method: 'GET',
            success: async function (res) {
                if (res.code !== 200 || !res.body || res.body.length === 0) {
                    alert('文档不存在: ' + docCode);
                    return;
                }

                // Response format matches setDocContent input:
                // [{ code, docTplName, docContent, data }]
                var docParams = res.body.map(function (item) {
                    return {
                        code: item.code,
                        docTplName: item.docTplName || '已保存文档',
                        docContent: item.docContent || '',
                        data: item.data || []
                    };
                });

                console.log('[EMR] Loaded document:', docParams[0].code, 'content length:', docParams[0].docContent.length);

                // Load into editor using tab manager
                if (window.tabManager) {
                    var title = docParams[0].docTplName || docParams[0].code;
                    await window.tabManager.createTab(title, {}, docParams, docParams[0]);
                }

                $('#emrSavedPanel').hide();
            },
            error: function () {
                alert('加载文档失败');
            }
        });
    }

    // ============================================================
    // Delete a document
    // ============================================================
    function deleteDocument(docCode) {
        if (!confirm('确认删除已保存的病历 "' + docCode + '"？')) return;

        $.ajax({
            url: EMR_SERVER + '/api/emr/' + docCode,
            method: 'DELETE',
            success: function () {
                refreshSavedDocsPanel();
                console.log('[EMR] Deleted:', docCode);
            },
            error: function () {
                alert('删除失败');
            }
        });
    }

    // ============================================================
    // Hook into document loading — check backend before loading template
    // ============================================================
    function hookDocumentLoading() {
        // Wait for tabManager to be available
        var checkInterval = setInterval(function () {
            if (window.tabManager && window.tabManager.editors) {
                clearInterval(checkInterval);
                // Override onNodeClick to check backend first
                var originalOnNodeClick = window.tabManager.onNodeClick.bind(window.tabManager);
                window.tabManager.onNodeClick = function (docCode, $node) {
                    // Check if we have a saved version
                    $.ajax({
                        url: EMR_SERVER + '/api/emr/' + docCode,
                        method: 'GET',
                        async: false,
                        success: function (res) {
                            if (res.code === 200 && res.body && res.body.length > 0) {
                                // Found saved version — ask user
                                if (confirm('发现已保存的病历版本，是否加载已保存的内容？\n（取消则加载模板原始内容）')) {
                                    var docParams = res.body.map(function (item) {
                                        return {
                                            code: item.code,
                                            docTplName: item.docTplName || '已保存文档',
                                            docContent: item.docContent || '',
                                            data: item.data || []
                                        };
                                    });
                                    window.tabManager.onDocumentLoaded(docParams);
                                    return;
                                }
                            }
                        },
                        error: function () {
                            // Backend not available or document not found — continue with template
                        }
                    });
                    // Call original handler
                    originalOnNodeClick(docCode, $node);
                };
                console.log('[EMR] Backend integration hooks installed');
            }
        }, 500);
    }

})(jQuery);
