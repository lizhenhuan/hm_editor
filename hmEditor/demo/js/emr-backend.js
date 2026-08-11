/**
 * EMR Backend Integration
 * Connects hmEditor demo to the local EMR persistence server (port 3073).
 * - Floating save button (bottom-right, always visible)
 * - Built-in toolbar save button hooked to backend
 * - Auto-load saved version when opening documents
 */
(function ($) {
    'use strict';

    var EMR_SERVER = 'http://127.0.0.1:3073';

    // ============================================================
    // Wait for DOM ready
    // ============================================================
    $(document).ready(function () {
        addFloatingSaveButton();
        hookDocumentLoading();
        console.log('[EMR] emr-backend.js v6 initialized');
    });

    // ============================================================
    // Floating save button — bottom-right corner, always visible
    // ============================================================
    function addFloatingSaveButton() {
        $('body').append(
            '<div style="position:fixed;bottom:30px;right:30px;z-index:99999;">' +
                '<button id="btnEmrSave" type="button" title="保存病历" ' +
                'style="width:64px;height:64px;border-radius:50%;background:#4CAF50;color:#fff;border:none;box-shadow:0 4px 12px rgba(0,0,0,0.3);cursor:pointer;font-size:26px;display:flex;align-items:center;justify-content:center;">💾</button>' +
            '</div>'
        );

        $('#btnEmrSave').on('click', handleSave);
        console.log('[EMR] Floating save button added');
    }

    // ============================================================
    // Handle save — shared by floating button and toolbar save
    // ============================================================
    async function handleSave() {
        try {
            var editor = await window.tabManager.getCurrentEditor();
            if (!editor) {
                alert('请先打开一个文档');
                return;
            }

            var docContent = await editor.getDocContent('');
            if (!docContent || docContent.length === 0) {
                alert('当前没有可保存的文档内容');
                return;
            }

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

            var $btn = $('#btnEmrSave');
            $btn.text('⏳').prop('disabled', true);

            $.ajax({
                url: EMR_SERVER + '/api/emr/save',
                method: 'POST',
                contentType: 'application/json',
                data: JSON.stringify(requestBody),
                success: function (res) {
                    if (res.code === 200) {
                        $btn.text('✅');
                        setTimeout(function () {
                            $btn.text('💾').prop('disabled', false);
                        }, 2000);
                        console.log('[EMR] 病历保存成功:', res);
                    } else {
                        alert('保存失败: ' + (res.message || '未知错误'));
                        $btn.text('💾').prop('disabled', false);
                    }
                },
                error: function (xhr) {
                    alert('保存失败: ' + (xhr.responseText || '服务器错误'));
                    $btn.text('💾').prop('disabled', false);
                }
            });
        } catch (e) {
            console.error('[EMR] Save error:', e);
            alert('保存出错: ' + e.message);
            $('#btnEmrSave').text('💾').prop('disabled', false);
        }
    }

    function getCurrentDocName(code) {
        if (window.tabManager && window.tabManager.currentTabId) {
            var tab = window.tabManager.editors[window.tabManager.currentTabId];
            if (tab && tab.title) return tab.title;
        }
        return code || '未命名文档';
    }

    // ============================================================
    // Hook createTab — two things after editor is created:
    // 1. Hook onToolbarCommandComplete to intercept built-in save button
    // 2. Auto-load saved version from backend if available
    // ============================================================
    function hookDocumentLoading() {
        var checkInterval = setInterval(function () {
            if (window.tabManager && window.tabManager.editors && typeof window.tabManager.createTab === 'function') {
                clearInterval(checkInterval);

                var originalCreateTab = window.tabManager.createTab.bind(window.tabManager);

                window.tabManager.createTab = async function (title, editorOptions, content, docParam) {
                    var result = await originalCreateTab(title, editorOptions, content, docParam);

                    // Hook the editor's built-in toolbar save button
                    if (result && result.editor) {
                        result.editor.onToolbarCommandComplete = function (command, type, data) {
                            console.log('[EMR] Toolbar command:', command, type);
                            var cmdStr = String(command || '').toLowerCase();
                            if (cmdStr.indexOf('save') >= 0) {
                                console.log('[EMR] Toolbar save detected:', command);
                                handleSave();
                            }
                        };
                    }

                    // Auto-load saved version from backend
                    if (content && Array.isArray(content) && content[0] && content[0].code) {
                        autoLoadSavedVersion(content[0].code);
                    }

                    return result;
                };

                // Handle tab that was auto-opened before hook was installed
                if (window.lastClickedDocCode) {
                    autoLoadSavedVersion(window.lastClickedDocCode);
                }

                console.log('[EMR] createTab hooks installed (toolbar save + auto-load)');
            }
        }, 500);
    }

    // Check backend for saved version and replace content in current editor
    function autoLoadSavedVersion(docCode) {
        $.ajax({
            url: EMR_SERVER + '/api/emr/' + docCode,
            method: 'GET',
            success: function (res) {
                if (res.code === 200 && res.body && res.body.length > 0) {
                    var docParams = res.body.map(function (item) {
                        return {
                            code: item.code,
                            docTplName: item.docTplName || '已保存文档',
                            docContent: item.docContent || '',
                            data: item.data || []
                        };
                    });
                    window.tabManager.getCurrentEditor().then(function (editor) {
                        if (editor) {
                            editor.setDocContent(docParams);
                            console.log('[EMR] Auto-loaded saved version:', docCode,
                                '(' + docParams[0].docContent.length + ' bytes)');
                        }
                    });
                }
            },
            error: function () { /* no saved version — keep template content */ }
        });
    }

})(jQuery);
