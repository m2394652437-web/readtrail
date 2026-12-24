#pragma once
#include "pdf_ink.h"
#include <QPdfDocument>
#include <QPdfWriter>
#include <QProcess>
#include <QTemporaryDir>

namespace readtrail {

// Use the same vector painter as the editor, in unzoomed PDF points.
// Keep the source PDF intact, including its text, links and outlines.
inline QString exportInkPdf(const PdfInk &ink, QPdfDocument &doc, const QString &source,
                            const QString &destination) {
    if (!doc.pageCount() || source.isEmpty()) return "请先打开 PDF。";
    if (QFileInfo::exists(destination)) return "请使用新的文件名，避免覆盖已有 PDF。";
    const auto qpdf = QStandardPaths::findExecutable("qpdf");
    if (qpdf.isEmpty()) return "导出带笔记的 PDF 需要安装 qpdf。";
    QTemporaryDir temp;
    if (!temp.isValid()) return "无法创建导出临时目录。";
    const QString overlay = temp.filePath("ink.pdf");
    const QString result = temp.filePath("result.pdf");
    {
        QPdfWriter writer(overlay);
        writer.setResolution(720);
        QPainter painter;
        for (int page = 0; page < doc.pageCount(); ++page) {
            if (!ink.pageReadable(page)) return QString("第 %1 页笔记读取失败，已停止导出。").arg(page + 1);
            const QSizeF points = doc.pagePointSize(page);
            const QPageSize size(points, QPageSize::Point, {}, QPageSize::ExactMatch);
            QPageLayout layout(size, QPageLayout::Portrait, {}, QPageLayout::Point);
            layout.setMode(QPageLayout::FullPageMode);
            if (points.isEmpty() || !writer.setPageLayout(layout) ||
                !(page ? writer.newPage() : painter.begin(&writer)))
                return "无法生成笔迹页面。";
            painter.setTransform(QTransform::fromScale(writer.width() / points.width(),
                                                        writer.height() / points.height()));
            ink.paint(painter, page);
        }
        if (!painter.end()) return "写入笔迹失败。";
    }
    QProcess merge;
    merge.start(qpdf, {source, "--overlay", overlay, "--", result});
    if (!merge.waitForFinished(120000) || merge.exitStatus() != QProcess::NormalExit ||
        (merge.exitCode() != 0 && merge.exitCode() != 3))
        return "合并 PDF 失败，请检查文件是否受密码保护或损坏。";
    QPdfDocument check;
    if (check.load(result) != QPdfDocument::Error::None || check.pageCount() != doc.pageCount())
        return "导出文件校验失败。";
    if (!QFile::copy(result, destination)) return "无法保存，请检查文件名、目录权限和可用空间。";
    return {};
}
}
