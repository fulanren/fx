import { doExport, openImportModal } from './settings.js';
import { toastError, toastSuccess } from '../ui/toast.js';

export async function exportFullBackup() {
  try {
    // 全量 ZIP，等价于“弹窗里全勾 + ZIP”
    await doExport(
      'zip',
      ['kg_tasks', 'kg_points', 'kg_tags', 'kg_outlines', 'images', 'files', 'kg_inbox', 'kg_settings'],
      [],   // targetTaskIds：空 = 全部
      [],   // targetChapterIds
      false,// onlyError
      false,// includeImagesInDoc（ZIP 用不到）
      'all',// imageExportVersion
      [],   // targetPointIds：空 = 全部
      { theme: 'macaron', density: 'normal', size: 'medium', color: '#5FA8C7' }
    );
  } catch (e) {
    console.error(e);
    toastError('导出失败：' + e.message);
  }
}

export function importFullBackup() {
  try { openImportModal(); }
  catch (e) { console.error(e); toastError('导入失败：' + e.message); }
}