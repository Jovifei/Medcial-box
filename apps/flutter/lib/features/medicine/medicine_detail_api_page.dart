import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/theme/app_colors.dart';
import '../../core/theme/app_typography.dart';
import '../../core/widgets/app_surfaces.dart';
import '../../core/widgets/apple_screen.dart';
import '../../core/widgets/expiry_date_wheel_picker.dart';
import '../../core/widgets/medicine_tags.dart';
import '../../core/widgets/private_medicine_image.dart';
import '../../data/api_client.dart';
import '../../data/api_medicine_repository.dart';
import '../../data/api_workflow_repository.dart';
import '../../models/medicine_models.dart';
import 'medicine_edit_details_page.dart';
import 'medicine_inventory_state.dart';

bool shouldSplitBatchOpening(BatchRecord batch, double openedQuantity) =>
    batch.openedState == 'unopened' &&
    batch.quantity != null &&
    openedQuantity > 0 &&
    batch.quantity! > openedQuantity;

class MedicineDetailApiPage extends StatefulWidget {
  const MedicineDetailApiPage({
    super.key,
    required this.repository,
    required this.workflow,
    required this.medicineId,
    this.imageLoader,
  });
  final ApiMedicineRepository repository;
  final ApiWorkflowRepository workflow;
  final String medicineId;
  final PrivateMedicineImageLoader? imageLoader;

  @override
  State<MedicineDetailApiPage> createState() => _MedicineDetailApiPageState();
}

class _MedicineDetailApiPageState extends State<MedicineDetailApiPage> {
  late PrivateMedicineImageLoader imageLoader;
  int _notesRequest = 0;
  late Future<MedicineRecord> medicineFuture;
  List<DosageNoteRecord> notes = const [];
  Object? notesFailure;
  bool submitting = false;

  @override
  void dispose() {
    _notesRequest++;
    if (widget.imageLoader == null) imageLoader.dispose();
    super.dispose();
  }

  @override
  void initState() {
    super.initState();
    imageLoader =
        widget.imageLoader ?? PrivateMedicineImageLoader(widget.workflow.api);
    medicineFuture = widget.repository.getMedicine(widget.medicineId);
    _loadNotes();
  }

  @override
  void didUpdateWidget(covariant MedicineDetailApiPage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.imageLoader != widget.imageLoader ||
        oldWidget.workflow.api != widget.workflow.api) {
      if (oldWidget.imageLoader == null) imageLoader.dispose();
      imageLoader =
          widget.imageLoader ?? PrivateMedicineImageLoader(widget.workflow.api);
    }
    if (oldWidget.repository != widget.repository ||
        oldWidget.medicineId != widget.medicineId) {
      notes = const [];
      notesFailure = null;
      medicineFuture = widget.repository.getMedicine(widget.medicineId);
      _loadNotes();
    }
  }

  void _reload() {
    setState(() {
      medicineFuture = widget.repository.getMedicine(widget.medicineId);
    });
    _loadNotes();
  }

  Future<void> _loadNotes() async {
    final request = ++_notesRequest;
    final api = widget.repository.api;
    final epoch = api.identityEpoch;
    final scope = api.identityState?.scopeSignal.value;
    bool current() =>
        mounted &&
        request == _notesRequest &&
        epoch == api.identityEpoch &&
        scope == api.identityState?.scopeSignal.value;
    try {
      final result = await widget.repository.listDosageNotes(widget.medicineId);
      if (current()) {
        setState(() {
          notes = result;
          notesFailure = null;
        });
      }
    } catch (error) {
      if (current()) setState(() => notesFailure = error);
    }
  }

  Future<void> _editTags(MedicineRecord medicine) async {
    final populations = medicine.populationTags.toSet();
    final purposes = medicine.purposeTags.toSet();
    final result = await showAppSheet<bool>(
      context,
      title: '补充用途与分类',
      builder: (context) => StatefulBuilder(
        builder: (context, update) => Column(
          children: [
            MedicineTagFields(
              populations: populations,
              purposes: purposes,
              onChanged: () => update(() {}),
            ),
            const SizedBox(height: 14),
            PrimaryButton(
              label: '保存分类',
              onPressed: () => Navigator.pop(context, true),
            ),
          ],
        ),
      ),
    );
    if (result != true || !mounted) return;
    setState(() => submitting = true);
    try {
      await widget.repository.updateMedicine(
        medicine.copyWith(
          populationTags: populations.toList(),
          purposeTags: purposes.toList(),
          tagSource: 'manual',
        ),
      );
      _reload();
    } catch (error) {
      if (mounted) _error(error);
    } finally {
      if (mounted) setState(() => submitting = false);
    }
  }

  Future<void> _editDetails() async {
    final api = widget.repository.api;
    final epoch = api.identityEpoch;
    final scope = api.identityState?.scopeSignal.value;
    final saved = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => MedicineEditDetailsPage(
          repository: widget.repository,
          medicineId: widget.medicineId,
        ),
      ),
    );
    if (!mounted ||
        saved != true ||
        scope == null ||
        epoch != api.identityEpoch ||
        scope != api.identityState?.scopeSignal.value) {
      return;
    }
    _reload();
  }

  Future<void> _addBatch(MedicineRecord medicine) async {
    final draft = await showAppSheet<_BatchDraft>(
      context,
      title: '新增库存批次',
      builder: (_) => const _BatchDraftForm(),
    );
    if (draft == null || !mounted) return;
    setState(() => submitting = true);
    try {
      await widget.repository.createBatch(medicine.id, draft.toPayload());
      _reload();
    } catch (error) {
      if (mounted) _error(error);
    } finally {
      if (mounted) setState(() => submitting = false);
    }
  }

  Future<void> _editQuantity(MedicineRecord medicine, BatchRecord batch) async {
    if (submitting) return;
    final repository = widget.repository;
    bool current() =>
        mounted &&
        widget.repository == repository &&
        widget.medicineId == medicine.id;
    _BatchDraft? draft;
    try {
      while (current()) {
        if (!mounted) return;
        if (submitting) setState(() => submitting = false);
        final result = await showAppSheet<_BatchDraft>(
          context,
          title: draft == null ? '修改库存批次' : '库存已更新，请核对后再保存',
          builder: (_) => _BatchDraftForm(batch: batch, draft: draft),
        );
        if (result == null || !current()) return;
        setState(() => submitting = true);
        try {
          await repository.updateBatch(
            medicine.id,
            batch.copyWith(
              quantity: result.quantity,
              unit: result.unit,
              clearConversion: result.unit != batch.unit,
              expiryValue: result.expiry,
              expiryPrecision: result.precision,
              lotNumber: result.lotNumber,
              clearLotNumber: result.lotNumber == null,
              storageLocation: result.storageLocation,
              clearStorageLocation: result.storageLocation == null,
            ),
          );
          if (current()) _reload();
          return;
        } on ApiException catch (error) {
          if (error.statusCode != 409 || !current()) rethrow;
          final latest = await repository.getMedicine(
            medicine.id,
            isCurrent: current,
          );
          if (!current()) return;
          if (repository.isOffline) rethrow;
          setState(() {
            medicineFuture = Future.value(latest);
          });
          final next = activeInventoryBatches(latest)
              .where((b) => b.id == batch.id)
              .firstOrNull;
          if (next == null ||
              latest.isArchived ||
              next.version == batch.version) {
            _error(error);
            return;
          }
          // 仅恢复本次改动，不把旧位置、批号和日期覆盖到家人的新记录。
          draft = result.afterConflict(batch, next);
          batch = next;
        }
      }
    } catch (error) {
      if (current()) _error(error);
    } finally {
      if (mounted) setState(() => submitting = false);
    }
  }

  Future<void> _markOpened(MedicineRecord medicine, BatchRecord batch) async {
    final draft = await showAppSheet<_OpeningDraft>(
      context,
      title: '记录开封信息',
      builder: (_) => _OpeningDraftForm(batch: batch),
    );
    if (draft == null || !mounted) return;
    setState(() => submitting = true);
    try {
      if (shouldSplitBatchOpening(batch, draft.splitQuantity)) {
        await widget.repository.splitAndOpenBatch(
          medicine: medicine,
          batch: batch,
          openedQuantity: draft.splitQuantity,
          openedAt: draft.openedAt,
          afterOpeningLimit: draft.limit,
        );
      } else {
        await widget.repository.updateBatch(
          medicine.id,
          batch.copyWith(
            openedState: 'opened',
            openedAt: draft.openedAt,
            afterOpeningLimit: draft.limit,
          ),
        );
      }
      _reload();
    } catch (error) {
      if (mounted) _error(error);
    } finally {
      if (mounted) setState(() => submitting = false);
    }
  }

  Future<void> _editThreshold(MedicineRecord medicine) async {
    final result = await showAppSheet<_ThresholdResult>(
      context,
      title: '库存不足提醒',
      builder: (_) => _ThresholdForm(initial: medicine.lowStockThreshold),
    );
    if (result == null || !mounted) return;
    setState(() => submitting = true);
    try {
      await widget.repository.updateMedicine(
        medicine.copyWith(
          lowStockThreshold: result.enabled
              ? StockThreshold(
                  quantity: result.quantity.toDouble(),
                  unit: result.unit,
                )
              : null,
          clearLowStockThreshold: !result.enabled,
        ),
      );
      _reload();
    } catch (error) {
      if (mounted) _error(error);
    } finally {
      if (mounted) setState(() => submitting = false);
    }
  }

  Future<void> _editNote(MedicineRecord medicine) async {
    final mine = notes.where((note) => note.isMine).firstOrNull;
    final content = await showAppSheet<String>(
      context,
      title: '个人剂量备注',
      builder: (_) => _PersonalNoteForm(initial: mine?.content ?? ''),
    );
    if (content == null || !mounted) return;
    setState(() => submitting = true);
    try {
      if (mine == null) {
        await widget.repository.createDosageNote(medicine.id, content: content);
      } else {
        await widget.repository.updateDosageNote(
          medicine.id,
          mine,
          content: content,
        );
      }
      await _loadNotes();
    } catch (error) {
      if (mounted) _error(error);
    } finally {
      if (mounted) setState(() => submitting = false);
    }
  }

  Future<void> _addRestock(MedicineRecord medicine) async {
    final units =
        medicine.lowStockThreshold?.unit ??
        medicine.batches.firstOrNull?.unit ??
        'box';
    final quantity = medicine.lowStockThreshold?.quantity;
    try {
      await widget.workflow.addRestockItem(
        medicineId: medicine.id,
        desiredQuantity: quantity,
        unit: units,
      );
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(const SnackBar(content: Text('已加入家庭补货清单')));
      }
    } catch (error) {
      if (mounted) _error(error);
    }
  }

  Future<void> _archive(MedicineRecord medicine) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('归档这项药品？'),
        content: Text(
          '“${medicine.name}”将从当前药箱移至归档记录。可在药箱状态筛选中查看摘要，暂不支持恢复到当前药箱。',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('归档'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    try {
      await widget.repository.archiveMedicine(medicine.id);
      if (mounted) context.pop();
    } catch (error) {
      if (mounted) _error(error);
    }
  }

  Future<void> _deleteMedicine(MedicineRecord medicine) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('删除这项药品？'),
        content: Text('“${medicine.name}”删除后进入回收站，30 天内可在“我的 → 回收站”恢复。确定删除？'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('删除'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    try {
      await widget.repository.deleteMedicine(medicine.id);
      if (mounted) context.pop();
    } catch (error) {
      if (mounted) _error(error);
    }
  }

  Future<void> _trashBatch(MedicineRecord medicine, BatchRecord batch) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('移入回收站？'),
        content: const Text('这个批次会从当前库存隐藏，可在“我的 → 回收站”中恢复。'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('移入回收站'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    try {
      await widget.repository.deleteBatch(medicine.id, batch.id);
      _reload();
    } catch (error) {
      if (mounted) _error(error);
    }
  }

  void _error(Object error) =>
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(friendlyApiError(error))));

  Future<void> _showMoreActions() async {
    final medicine = await medicineFuture;
    if (!mounted || submitting) return;
    if (!mounted) return;
    final action = await showCupertinoModalPopup<String>(
      context: context,
      builder: (sheetContext) => CupertinoActionSheet(
        title: const Text('更多操作'),
        actions: [
          for (final entry in const [
            ('tags', '补充用途与分类'),
            ('threshold', '低库存提醒'),
            ('note', '个人剂量备注'),
            ('restock', '加入补货清单'),
            ('plan', '创建用药计划'),
            ('export', '导出药箱清单'),
            ('history', '家庭变更记录'),
          ])
            CupertinoActionSheetAction(
              onPressed: () => Navigator.of(sheetContext).pop(entry.$1),
              child: Text(entry.$2),
            ),
          CupertinoActionSheetAction(
            onPressed: () => Navigator.of(sheetContext).pop('archive'),
            child: const Text('归档药品'),
          ),
          CupertinoActionSheetAction(
            isDestructiveAction: true,
            onPressed: () => Navigator.of(sheetContext).pop('delete'),
            child: const Text('删除药品'),
          ),
        ],
        cancelButton: CupertinoActionSheetAction(
          onPressed: () => Navigator.of(sheetContext).pop(),
          child: const Text('取消'),
        ),
      ),
    );
    if (!mounted || !context.mounted) return;
    switch (action) {
      case 'tags':
        _editTags(medicine);
      case 'threshold':
        _editThreshold(medicine);
      case 'note':
        _editNote(medicine);
      case 'restock':
        _addRestock(medicine);
      case 'plan':
        context.push('/plans/new');
      case 'export':
        context.push('/export');
      case 'history':
        context.push('/audit');
      case 'archive':
        _archive(medicine);
      case 'delete':
        _deleteMedicine(medicine);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: appleAppBar(
      '药品详情',
      actions: [
        CupertinoButton(
          key: const Key('medicine-detail-more'),
          padding: EdgeInsets.zero,
          // 命中区/语义框 48x48（导航栏收敛为 48x44）；图标贴右缘，位置不变。
          minimumSize: const Size(48, 48),
          alignment: Alignment.centerRight,
          onPressed: submitting ? null : _showMoreActions,
          child: const Icon(CupertinoIcons.ellipsis_circle, size: 22),
        ),
      ],
    ),
    bottomNavigationBar: FutureBuilder<MedicineRecord>(
      future: medicineFuture,
      builder: (context, snapshot) {
        if (!snapshot.hasData ||
            snapshot.connectionState != ConnectionState.done) {
          return const SizedBox.shrink();
        }
        final medicine = snapshot.data!;
        return SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 6, 12, 12),
            child: LayoutBuilder(
              builder: (context, constraints) {
                final photo = SoftButton(
                  label: '补拍',
                  icon: CupertinoIcons.camera,
                  onPressed: () =>
                      context.push('/medicine/${medicine.id}/leaflet-photos'),
                );
                final edit = SoftButton(
                  label: '编辑资料',
                  icon: CupertinoIcons.pencil,
                  onPressed: submitting ? null : _editDetails,
                );
                if (constraints.maxWidth < 340 ||
                    MediaQuery.textScalerOf(context).scale(16) > 24) {
                  return Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [photo, const SizedBox(height: 8), edit],
                  );
                }
                return Row(
                  children: [
                    Expanded(child: photo),
                    const SizedBox(width: 8),
                    Expanded(child: edit),
                  ],
                );
              },
            ),
          ),
        );
      },
    ),
    body: FutureBuilder<MedicineRecord>(
      future: medicineFuture,
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done) {
          return const Center(child: CircularProgressIndicator());
        }
        if (snapshot.hasError || !snapshot.hasData) {
          return AppPage(
            child: Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    snapshot.hasError
                        ? friendlyApiError(snapshot.error!)
                        : '找不到这项药品',
                  ),
                  const SizedBox(height: 12),
                  SoftButton(label: '返回药箱', onPressed: () => context.pop()),
                ],
              ),
            ),
          );
        }
        final medicine = snapshot.data!;
        final secondary = AppSemanticColors.cabinetSecondary.resolveFrom(
          context,
        );
        final action = AppSemanticColors.cabinetLink.resolveFrom(context);
        return Stack(
          children: [
            AppPage(
              padding: const EdgeInsets.fromLTRB(16, 10, 16, 30),
              child: ListView(
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(4, 2, 4, 0),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Semantics(
                          header: true,
                          child: Text(
                            medicine.name,
                            style: AppType.largeTitle.copyWith(
                              color: CupertinoColors.label.resolveFrom(context),
                            ),
                          ),
                        ),
                        const SizedBox(height: 4),
                        Text(
                          medicine.specificationDisplay,
                          style: AppType.callout.copyWith(color: secondary),
                        ),
                        if (medicine.brand?.isNotEmpty == true ||
                            medicine.manufacturer?.isNotEmpty == true) ...[
                          const SizedBox(height: 6),
                          Text(
                            [
                              if (medicine.brand?.isNotEmpty == true)
                                '品牌：${medicine.brand}',
                              if (medicine.manufacturer?.isNotEmpty == true)
                                '厂家：${medicine.manufacturer}',
                            ].join(' · '),
                            style: AppType.subhead.copyWith(color: secondary),
                          ),
                        ],
                        InkWell(
                          onTap: submitting ? null : () => _editTags(medicine),
                          child: ConstrainedBox(
                            constraints: const BoxConstraints(minHeight: 48),
                            child: Row(
                              children: [
                                Icon(
                                  CupertinoIcons.tag_fill,
                                  size: 16,
                                  color: AppSemanticColors.systemIndigo,
                                ),
                                const SizedBox(width: 8),
                                Expanded(
                                  child: Text(
                                    medicine.purposeTags.isEmpty
                                        ? medicine.purposeCategory ?? '用途待补充'
                                        : medicine.purposeTags
                                              .map(
                                                (v) =>
                                                    medicinePurposeLabels[v] ??
                                                    v,
                                              )
                                              .join(' · '),
                                    style: AppType.callout.copyWith(
                                      color: action,
                                    ),
                                  ),
                                ),
                                Icon(
                                  CupertinoIcons.pencil,
                                  size: 19,
                                  color: action,
                                ),
                              ],
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 12),
                  _InventorySummary(medicine: medicine),
                  const SizedBox(height: 12),
                  AppCard(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Expanded(
                              child: Text(
                                '库存批次',
                                style: AppType.title3.copyWith(
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                            ),
                            Flexible(
                              child: Align(
                                alignment: Alignment.centerRight,
                                child: TextButton.icon(
                                  onPressed: submitting
                                      ? null
                                      : () => _addBatch(medicine),
                                  style: TextButton.styleFrom(
                                    minimumSize: const Size(48, 48),
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 2,
                                    ),
                                    foregroundColor: action,
                                  ),
                                  icon: const Icon(
                                    CupertinoIcons.plus_circle_fill,
                                    size: 18,
                                  ),
                                  label: const Text('新增一个批次'),
                                ),
                              ),
                            ),
                          ],
                        ),
                        if (medicine.batches.isNotEmpty)
                          Text(
                            '位置　·　余量　·　包装有效期',
                            style: AppType.subhead.copyWith(
                              color: AppSemanticColors.cabinetSecondary
                                  .resolveFrom(context),
                            ),
                          ),
                        if (medicine.batches.isEmpty)
                          const Padding(
                            padding: EdgeInsets.symmetric(vertical: 10),
                            child: Text('暂无库存批次。'),
                          )
                        else
                          for (var i = 0; i < medicine.batches.length; i++) ...[
                            if (i > 0)
                              Divider(
                                height: 0.5,
                                thickness: 0.5,
                                color: CupertinoColors.separator.resolveFrom(
                                  context,
                                ),
                              ),
                            _BatchCard(
                              enabled: !submitting,
                              batch: medicine.batches[i],
                              onQuantity: () =>
                                  _editQuantity(medicine, medicine.batches[i]),
                              onOpen:
                                  medicine.batches[i].openedState == 'opened'
                                  ? null
                                  : () => _markOpened(
                                      medicine,
                                      medicine.batches[i],
                                    ),
                              onTrash: () =>
                                  _trashBatch(medicine, medicine.batches[i]),
                            ),
                          ],
                      ],
                    ),
                  ),
                  const SizedBox(height: 12),
                  AppCard(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          '照片与资料',
                          style: Theme.of(context).textTheme.titleLarge,
                        ),
                        const SizedBox(height: 8),
                        ClipRRect(
                          borderRadius: BorderRadius.circular(14),
                          child: PrivateMedicineImage(
                            loader: imageLoader,
                            medicineId: medicine.id,
                            photoId: medicine.coverPhotoId,
                            width: 144,
                            height: 120,
                            onTap: () => context.push(
                              '/medicine/${medicine.id}/leaflet-photos',
                            ),
                          ),
                        ),
                        const SizedBox(height: 8),
                        SoftButton(
                          label: '查看或添加说明书照片',
                          icon: Icons.photo_library_outlined,
                          onPressed: () => context.push(
                            '/medicine/${medicine.id}/leaflet-photos',
                          ),
                        ),
                        ExpansionTile(
                          tilePadding: EdgeInsets.zero,
                          title: Text(
                            '说明书与资料来源',
                            style: Theme.of(context).textTheme.titleSmall,
                          ),
                          subtitle: Text(
                            _leafletStatus(medicine.leaflet.reviewStatus),
                          ),
                          children: [
                            _InfoLine(
                              label: '用途摘要',
                              value: medicine.leaflet.purposeSummary,
                            ),
                            _InfoLine(
                              label: '说明书用法用量',
                              value: medicine.leaflet.packageUsageSummary,
                            ),
                            _InfoLine(
                              label: '禁忌',
                              value: medicine.leaflet.contraindicationsSummary,
                            ),
                            _InfoLine(
                              label: '注意事项',
                              value: medicine.leaflet.precautionsSummary,
                            ),
                            _InfoLine(
                              label: '资料来源',
                              value: medicine.leaflet.source,
                            ),
                            const Padding(
                              padding: EdgeInsets.only(bottom: 8),
                              child: Text('联网资料或图片内容仍需按厂家、规格和批准文号人工核对。'),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 14),
                  Text(
                    '药品库存仅用于记录；请以包装说明书和专业医护人员意见为准。',
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                ],
              ),
            ),
            if (submitting)
              const Positioned.fill(
                child: ColoredBox(
                  color: Color(0x22000000),
                  child: Center(child: CircularProgressIndicator()),
                ),
              ),
          ],
        );
      },
    ),
  );
}

class _InventorySummary extends StatelessWidget {
  const _InventorySummary({required this.medicine});

  final MedicineRecord medicine;

  @override
  Widget build(BuildContext context) {
    final attention = medicineAttention(medicine);
    final batches = activeInventoryBatches(medicine);
    final locations = inventoryLocations(medicine);
    final placeCount = locations.keys.where((p) => p.isNotEmpty).length;
    final dates =
        batches
            .map(batchInventoryExpiry)
            .whereType<({String sortKey, String label})>()
            .toList()
          ..sort((a, b) => a.sortKey.compareTo(b.sortKey));
    final alertColor =
        attention == MedicineAttention.expired ||
            attention == MedicineAttention.exhausted
        ? AppSemanticColors.dangerLabel.resolveFrom(context)
        : AppSemanticColors.warningLabel.resolveFrom(context);
    return AppCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (attention != null) ...[
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: alertColor.withValues(alpha: 0.075),
                borderRadius: BorderRadius.circular(10),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Icon(
                        CupertinoIcons.exclamationmark_circle_fill,
                        color: alertColor,
                        size: 18,
                      ),
                      const SizedBox(width: 6),
                      Expanded(
                        child: Text(
                          medicineAttentionLabel(attention),
                          style: AppType.headline.copyWith(color: alertColor),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Text(
                    medicineAttentionReason(medicine, attention),
                    style: AppType.subhead.copyWith(color: alertColor),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 14),
          ],
          LayoutBuilder(
            builder: (context, constraints) {
              final stacked =
                  constraints.maxWidth < 280 ||
                  MediaQuery.textScalerOf(context).scale(16) > 24;
              final items = [
                _InventoryValue(
                  label: '目前余量',
                  icon: CupertinoIcons.cube_box_fill,
                  tint: AppSemanticColors.systemIndigo,
                  value: medicineInventoryQuantity(medicine),
                ),
                _InventoryValue(
                  label: '存放位置',
                  icon: CupertinoIcons.location_solid,
                  tint: AppSemanticColors.systemBlue,
                  value: placeCount == 0
                      ? '未填写'
                      : '$placeCount 处${locations.containsKey('') ? ' + 未填' : ''}',
                ),
                _InventoryValue(
                  icon: CupertinoIcons.square_stack_fill,
                  tint: AppSemanticColors.systemOrange,
                  label: '在库批次',
                  value: '${batches.length} 批',
                ),
              ];
              if (stacked) {
                return Wrap(spacing: 20, runSpacing: 12, children: items);
              }
              return Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [for (final item in items) Expanded(child: item)],
              );
            },
          ),
          const SizedBox(height: 14),
          const Divider(height: 1, thickness: 0.5),
          const SizedBox(height: 12),
          Wrap(
            spacing: 10,
            children: [
              Text(
                '最近管理期限',
                style: AppType.subhead.copyWith(
                  color: AppSemanticColors.cabinetSecondary.resolveFrom(
                    context,
                  ),
                ),
              ),
              Text(
                dates.isEmpty ? '待补充' : dates.first.label,
                style: AppType.callout,
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _InventoryValue extends StatelessWidget {
  const _InventoryValue({
    required this.label,
    required this.value,
    required this.icon,
    required this.tint,
  });
  final IconData icon;
  final Color tint;
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Wrap(
        crossAxisAlignment: WrapCrossAlignment.center,
        spacing: 4,
        children: [
          Icon(icon, color: tint, size: 15),
          Text(
            label,
            style: AppType.footnote.copyWith(
              color: AppSemanticColors.cabinetSecondary.resolveFrom(context),
            ),
          ),
        ],
      ),
      const SizedBox(height: 4),
      Text(
        value,
        style: AppType.title2.copyWith(
          color: CupertinoColors.label.resolveFrom(context),
          fontWeight: FontWeight.w600,
        ),
      ),
    ],
  );
}

class _BatchCard extends StatelessWidget {
  const _BatchCard({
    required this.batch,
    required this.enabled,
    required this.onQuantity,
    required this.onOpen,
    required this.onTrash,
  });
  final BatchRecord batch;
  final bool enabled;
  final VoidCallback onQuantity;
  final VoidCallback? onOpen;
  final VoidCallback onTrash;

  @override
  Widget build(BuildContext context) {
    final location = batch.storageLocation?.trim() ?? '';
    final secondary = AppSemanticColors.cabinetSecondary.resolveFrom(context);
    final terms = [
      if (batch.lotNumber?.isNotEmpty == true) '批号 ${batch.lotNumber}',
      _openedLabel(batch.openedState),
      if (batch.openedAt != null) batch.openedAt!,
      if (batch.dispositionStatus == 'handled') '已处理',
    ];
    final dateColor = batch.isExpired
        ? AppSemanticColors.dangerLabel.resolveFrom(context)
        : [
            'due_this_month',
            'expiring_soon',
          ].contains(batch.managementExpiryState.state)
        ? AppSemanticColors.warningLabel.resolveFrom(context)
        : CupertinoColors.label.resolveFrom(context);
    final expiry = batch.expiryDisplay;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        InkWell(
          key: ValueKey('batch-row-${batch.id}'),
          onTap: enabled ? onQuantity : null,
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 12),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                LayoutBuilder(
                  builder: (context, constraints) {
                    final items = [
                      Text(
                        location.isEmpty ? '位置未填' : location,
                        style: Theme.of(context).textTheme.titleSmall,
                      ),
                      Text(
                        batch.quantityDisplay,
                        style: Theme.of(context).textTheme.titleSmall,
                      ),
                      Text(
                        expiry,
                        style: AppType.callout.copyWith(color: dateColor),
                      ),
                    ];
                    if (constraints.maxWidth < 285 ||
                        MediaQuery.textScalerOf(context).scale(15) > 17) {
                      return Wrap(spacing: 16, runSpacing: 6, children: items);
                    }
                    return Row(
                      children: [
                        Expanded(flex: 4, child: items[0]),
                        const SizedBox(width: 6),
                        Expanded(flex: 3, child: items[1]),
                        const SizedBox(width: 6),
                        items[2],
                      ],
                    );
                  },
                ),
                const SizedBox(height: 6),
                Text(
                  terms.join(' · '),
                  style: AppType.subhead.copyWith(color: secondary),
                ),
                if (batch.afterOpeningLimit != null)
                  Text(
                    '开封期限：${batch.afterOpeningLimit!.isDate ? batch.afterOpeningLimit!.date : '${batch.afterOpeningLimit!.value}${batch.afterOpeningLimit!.unit == 'month' ? '个月' : '天'}'} · ${batch.afterOpeningLimit!.source ?? '来源待核对'}',
                    style: AppType.callout,
                  ),
                if (batch.managementExpiryDate != null &&
                    batch.managementExpirySource == 'opened')
                  Text(
                    '按开封期限管理 · ${batch.managementExpiryDate}',
                    style: AppType.callout.copyWith(color: dateColor),
                  ),
              ],
            ),
          ),
        ),
        Row(
          children: [
            Expanded(
              child: Align(
                alignment: Alignment.centerLeft,
                child: TextButton.icon(
                  onPressed: enabled ? onQuantity : null,
                  style: TextButton.styleFrom(
                    minimumSize: const Size(48, 48),
                    padding: EdgeInsets.zero,
                    foregroundColor: AppSemanticColors.cabinetLink.resolveFrom(
                      context,
                    ),
                  ),
                  icon: const Icon(CupertinoIcons.pencil_circle, size: 18),
                  label: const Text('修改库存批次'),
                ),
              ),
            ),
            PopupMenuButton<String>(
              enabled: enabled,
              tooltip: '批次操作',
              onSelected: (value) {
                if (value == 'trash') onTrash();
                if (value == 'open') onOpen?.call();
              },
              itemBuilder: (_) => [
                if (onOpen != null)
                  const PopupMenuItem(value: 'open', child: Text('标记开封')),
                const PopupMenuItem(value: 'trash', child: Text('移入回收站')),
              ],
            ),
          ],
        ),
      ],
    );
  }
}

class _BatchDraft {
  const _BatchDraft({
    required this.quantity,
    required this.unit,
    required this.expiry,
    required this.precision,
    required this.lotNumber,
    required this.storageLocation,
  });
  final double? quantity;
  final String unit;
  final String? expiry;
  final String precision;
  final String? lotNumber;
  final String? storageLocation;

  _BatchDraft afterConflict(BatchRecord previous, BatchRecord latest) {
    final sameUnit = previous.unit == latest.unit;
    final changedDate =
        expiry != previous.expiryValue || precision != previous.expiryPrecision;
    return _BatchDraft(
      quantity: !sameUnit
          ? null
          : quantity == previous.quantity && unit == previous.unit
          ? latest.quantity
          : quantity,
      unit: sameUnit ? unit : latest.unit,
      expiry: changedDate ? expiry : latest.expiryValue,
      precision: changedDate ? precision : latest.expiryPrecision,
      lotNumber: lotNumber == previous.lotNumber ? latest.lotNumber : lotNumber,
      storageLocation: storageLocation == previous.storageLocation
          ? latest.storageLocation
          : storageLocation,
    );
  }

  Map<String, Object?> toPayload() => {
    'quantity': quantity,
    'unit': unit,
    'lotNumber': lotNumber,
    'expiry': {'value': expiry, 'precision': precision},
    'storageLocation': storageLocation,
    'openedState': 'unknown',
  };
}

class _BatchDraftForm extends StatefulWidget {
  const _BatchDraftForm({this.batch, this.draft});
  final _BatchDraft? draft;
  final BatchRecord? batch;
  @override
  State<_BatchDraftForm> createState() => _BatchDraftFormState();
}

class _BatchDraftFormState extends State<_BatchDraftForm> {
  late final initialQuantity = widget.draft == null
      ? widget.batch?.quantity
      : widget.draft!.quantity;
  late final quantity = TextEditingController(
    text: initialQuantity == null ? '' : quantityText(initialQuantity),
  );
  late final expiry = TextEditingController(
    text: widget.draft?.expiry ?? widget.batch?.expiryValue ?? '',
  );
  late final lot = TextEditingController(
    text:
        (widget.draft == null
            ? widget.batch?.lotNumber
            : widget.draft!.lotNumber) ??
        '',
  );
  late final location = TextEditingController(
    text:
        (widget.draft == null
            ? widget.batch?.storageLocation
            : widget.draft!.storageLocation) ??
        '',
  );
  late String unit = widget.draft?.unit ?? widget.batch?.unit ?? 'box';
  late String precision =
      (widget.draft?.precision ?? widget.batch?.expiryPrecision) == 'month'
      ? 'month'
      : 'day';
  // 月份没有具体的日。来回切换只恢复同一月份内明确选过的日期。
  String _knownDay = '';
  String _knownMonth = '';

  void _changePrecision(String? next) {
    if (next == null || next == precision) return;
    setState(() {
      final value = expiry.text;
      if (next == 'month') {
        if (_validExpiry(value, 'day')) {
          _knownDay = value;
          _knownMonth = value.substring(0, 7);
        }
        expiry.text = _knownMonth;
      } else {
        _knownMonth = value;
        expiry.text = _knownDay.startsWith('$value-') ? _knownDay : '';
      }
      precision = next;
    });
  }

  Future<void> _invalid(String message) => showDialog<void>(
    context: context,
    builder: (context) => AlertDialog(
      title: const Text('请核对批次信息'),
      content: Text(message),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: const Text('知道了'),
        ),
      ],
    ),
  );

  @override
  void dispose() {
    quantity.dispose();
    expiry.dispose();
    lot.dispose();
    location.dispose();
    super.dispose();
  }

  // 常规宽度并排显示，给软键盘上方的核对与保存留空间。
  Widget _pair(Widget first, Widget second) => LayoutBuilder(
    builder: (context, constraints) {
      if (constraints.maxWidth < 328 ||
          MediaQuery.textScalerOf(context).scale(16) > 18) {
        return Column(children: [first, const SizedBox(height: 10), second]);
      }
      return Row(
        children: [
          Expanded(child: first),
          const SizedBox(width: 12),
          Expanded(child: second),
        ],
      );
    },
  );

  @override
  Widget build(BuildContext context) => Column(
    children: [
      _pair(
        TextField(
          controller: quantity,
          key: const Key('batch-quantity'),
          keyboardType: const TextInputType.numberWithOptions(decimal: true),
          decoration: const InputDecoration(labelText: '数量（必填）'),
        ),
        DropdownButtonFormField<String>(
          initialValue: unit,
          decoration: const InputDecoration(labelText: '单位'),
          items: kQuantityUnitValues
              .map(
                (value) => DropdownMenuItem<String>(
                  value: value,
                  child: Text(unitLabel(value)),
                ),
              )
              .toList(growable: false),
          onChanged: (value) => setState(() => unit = value ?? 'box'),
        ),
      ),
      const SizedBox(height: 10),
      MedicineDateField(
        controller: expiry,
        label: '包装有效期（必填）',
        precision: precision,
        onChanged: () => setState(() {}),
      ),
      const SizedBox(height: 6),
      SizedBox(
        width: double.infinity,
        child: CupertinoSlidingSegmentedControl<String>(
          groupValue: precision,
          onValueChanged: _changePrecision,
          children: const {
            'day': Padding(
              padding: EdgeInsets.symmetric(vertical: 10),
              child: Text('精确到日'),
            ),
            'month': Padding(
              padding: EdgeInsets.symmetric(vertical: 10),
              child: Text('精确到月'),
            ),
          },
        ),
      ),
      const SizedBox(height: 10),
      _pair(
        TextField(
          controller: lot,
          decoration: const InputDecoration(labelText: '批号（选填）'),
        ),
        TextField(
          controller: location,
          decoration: const InputDecoration(labelText: '存放位置（选填）'),
        ),
      ),
      const SizedBox(height: 14),
      if (widget.batch case final original?)
        ValueListenableBuilder<TextEditingValue>(
          valueListenable: quantity,
          builder: (context, value, _) {
            final parsed = parseQuantityByUnit(value.text.trim(), unit);
            final next = parsed == null
                ? '待填写'
                : '${quantityText(parsed)}${unitLabel(unit)}';
            return Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Semantics(
                liveRegion: true,
                child: Container(
                  width: double.infinity,
                  padding: const EdgeInsets.symmetric(
                    vertical: 6,
                    horizontal: 12,
                  ),
                  decoration: BoxDecoration(
                    color: CupertinoColors.tertiarySystemFill.resolveFrom(
                      context,
                    ),
                    borderRadius: BorderRadius.circular(14),
                  ),
                  child: Text(
                    '原值 ${original.quantityDisplay} → 新值 $next',
                    textAlign: TextAlign.center,
                    style: AppType.headline.copyWith(
                      color: CupertinoColors.label.resolveFrom(context),
                    ),
                  ),
                ),
              ),
            );
          },
        ),
      PrimaryButton(
        label: widget.batch == null ? '新增批次' : '保存修改',
        onPressed: () {
          final rawQuantity = quantity.text.trim();
          // R08：按单位解析——毫升允许最多 3 位小数，计件单位要求非负整数；空＝未知。
          final parsed = rawQuantity.isEmpty
              ? null
              : parseQuantityByUnit(rawQuantity, unit);
          if (parsed == null) {
            _invalid(
              rawQuantity.isEmpty ? '请填写数量并选择单位。' : quantityInputError(unit),
            );
            return;
          }
          final rawExpiry = expiry.text.trim();
          final precision = this.precision;
          if (rawExpiry.isEmpty || !_validExpiry(rawExpiry, precision)) {
            _invalid('请选择包装有效期；精确到月或日请按实物标注核对。');
            return;
          }
          Navigator.pop(
            context,
            _BatchDraft(
              quantity: parsed,
              unit: unit,
              expiry: rawExpiry.isEmpty ? null : rawExpiry,
              precision: precision,
              lotNumber: _nullableText(lot.text),
              storageLocation: _nullableText(location.text),
            ),
          );
        },
      ),
    ],
  );
}

class _OpeningDraft {
  const _OpeningDraft({
    required this.openedAt,
    required this.splitQuantity,
    this.limit,
  });
  final String openedAt;
  final double splitQuantity;
  final AfterOpeningLimit? limit;
}

class _OpeningDraftForm extends StatefulWidget {
  const _OpeningDraftForm({required this.batch});
  final BatchRecord batch;
  @override
  State<_OpeningDraftForm> createState() => _OpeningDraftFormState();
}

class _OpeningDraftFormState extends State<_OpeningDraftForm> {
  late final date = TextEditingController(
    text: widget.batch.openedAt ?? _date(DateTime.now()),
  );
  final value = TextEditingController();
  final expiryDate = TextEditingController();
  final split = TextEditingController(text: '1');
  String unit = 'day';
  String kind = 'duration';
  @override
  void dispose() {
    date.dispose();
    value.dispose();
    expiryDate.dispose();
    split.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Column(
    children: [
      MedicineDateField(
        controller: date,
        label: '开封日期',
        onChanged: () => setState(() {}),
      ),
      if (widget.batch.openedState == 'unopened' &&
          widget.batch.quantity != null &&
          widget.batch.quantity! > 1) ...[
        const SizedBox(height: 10),
        TextField(
          controller: split,
          keyboardType: const TextInputType.numberWithOptions(decimal: true),
          decoration: InputDecoration(
            labelText: '从未开封库存拆出数量（${unitLabel(widget.batch.unit)}）',
            hintText: '默认 1',
          ),
        ),
        const Padding(
          padding: EdgeInsets.only(top: 5),
          child: Text('拆分将通过一次药品版本更新同时保存，原批次的有效期和批号会保留。'),
        ),
      ] else if (widget.batch.openedState != 'unopened' &&
          widget.batch.quantity != null &&
          widget.batch.quantity! > 1) ...[
        const SizedBox(height: 8),
        const Text('开封状态尚未核实。本次会将整批记录为已开封，不会拆分余量；如只开封了部分，请先核实并标记该批次为未开封。'),
      ],
      const SizedBox(height: 10),
      SegmentedButton<String>(
        segments: const [
          ButtonSegment(value: 'duration', label: Text('按经过时长')),
          ButtonSegment(value: 'date', label: Text('直接截止日期')),
        ],
        selected: {kind},
        onSelectionChanged: (values) => setState(() => kind = values.first),
      ),
      const SizedBox(height: 10),
      if (kind == 'duration')
        Row(
          children: [
            Expanded(
              child: TextField(
                controller: value,
                keyboardType: TextInputType.number,
                decoration: const InputDecoration(
                  labelText: '开封后期限',
                  hintText: '不确定留空',
                ),
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: DropdownButtonFormField<String>(
                initialValue: unit,
                decoration: const InputDecoration(labelText: '单位'),
                items: const [
                  DropdownMenuItem(value: 'day', child: Text('天')),
                  DropdownMenuItem(value: 'month', child: Text('月')),
                ],
                onChanged: (v) => setState(() => unit = v ?? 'day'),
              ),
            ),
          ],
        )
      else
        MedicineDateField(
          controller: expiryDate,
          label: '开封后截止日期（选填）',
          onChanged: () => setState(() {}),
        ),
      const SizedBox(height: 14),
      PrimaryButton(
        label:
            widget.batch.openedState != 'unopened' &&
                widget.batch.quantity != null &&
                widget.batch.quantity! > 1
            ? '确认整批已开封'
            : '保存开封信息',
        onPressed: () {
          final openDate = date.text.trim();
          if (!_validExpiry(openDate, 'day')) {
            ScaffoldMessenger.of(context)
                .showSnackBar(const SnackBar(content: Text('请填写有效的开封日期。')));
            return;
          }
          final splitRaw = split.text.trim();
          // R08：拆出数量按批次单位解析——毫升可小数，计件单位必须整数；留空默认 1。
          final splitQuantity = splitRaw.isEmpty
              ? 1.0
              : parseQuantityByUnit(splitRaw, widget.batch.unit);
          if (splitQuantity == null) {
            ScaffoldMessenger.of(context).showSnackBar(
              SnackBar(
                content: Text(
                  quantityInputError(widget.batch.unit, prefix: '拆分数量'),
                ),
              ),
            );
            return;
          }
          if (widget.batch.openedState == 'unopened' &&
              widget.batch.quantity != null &&
              widget.batch.quantity! > 1 &&
              (splitQuantity <= 0 || splitQuantity >= widget.batch.quantity!)) {
            ScaffoldMessenger.of(context).showSnackBar(
              const SnackBar(content: Text('拆分数量需大于 0 且小于当前批次余量，须保留正余量。')),
            );
            return;
          }
          AfterOpeningLimit? limit;
          if (kind == 'date') {
            final raw = expiryDate.text.trim();
            if (raw.isNotEmpty && !_validExpiry(raw, 'day')) {
              ScaffoldMessenger.of(context)
                  .showSnackBar(const SnackBar(content: Text('开封后截止日期无效。')));
              return;
            }
            if (raw.isNotEmpty) {
              limit = AfterOpeningLimit.date(date: raw, source: 'user');
            }
          } else {
            final raw = value.text.trim();
            final parsed = raw.isEmpty ? null : int.tryParse(raw);
            if (raw.isNotEmpty && (parsed == null || parsed <= 0)) {
              ScaffoldMessenger.of(context)
                  .showSnackBar(const SnackBar(content: Text('开封期限请输入正整数。')));
              return;
            }
            if (parsed != null) {
              limit = AfterOpeningLimit.duration(
                value: parsed,
                unit: unit,
                source: 'user',
              );
            }
          }
          Navigator.pop(
            context,
            _OpeningDraft(
              openedAt: openDate,
              splitQuantity: splitQuantity,
              limit: limit,
            ),
          );
        },
      ),
    ],
  );
}

class _ThresholdResult {
  const _ThresholdResult({
    required this.enabled,
    required this.quantity,
    required this.unit,
  });
  final bool enabled;
  final double quantity;
  final String unit;
}

class _ThresholdForm extends StatefulWidget {
  const _ThresholdForm({required this.initial});
  final StockThreshold? initial;
  @override
  State<_ThresholdForm> createState() => _ThresholdFormState();
}

class _ThresholdFormState extends State<_ThresholdForm> {
  // R08：整数阈值回显"10"而不是"10.0"。
  late final controller = TextEditingController(
    text: widget.initial == null ? '2' : quantityText(widget.initial!.quantity),
  );
  late String unit = widget.initial?.unit ?? 'box';
  bool enabled = true;
  @override
  void dispose() {
    controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Column(
    children: [
      SwitchListTile.adaptive(
        title: const Text('开启低库存提醒'),
        value: enabled,
        onChanged: (value) => setState(() => enabled = value),
      ),
      if (enabled) ...[
        TextField(
          controller: controller,
          keyboardType: const TextInputType.numberWithOptions(decimal: true),
          decoration: const InputDecoration(
            labelText: '提醒阈值',
            helperText: '库存小于或等于此值时提示',
          ),
        ),
        const SizedBox(height: 10),
        DropdownButtonFormField<String>(
          initialValue: unit,
          decoration: const InputDecoration(labelText: '阈值单位'),
          items: kQuantityUnitValues
              .map(
                (value) => DropdownMenuItem<String>(
                  value: value,
                  child: Text(unitLabel(value)),
                ),
              )
              .toList(growable: false),
          onChanged: (value) => setState(() => unit = value ?? 'box'),
        ),
        const SizedBox(height: 8),
        const Text('不同单位仅在有用户确认的包装换算数时合计；未知数量会显示为“库存待核对”。'),
      ],
      const SizedBox(height: 12),
      PrimaryButton(
        label: '保存提醒设置',
        onPressed: () {
          // R08：阈值按单位解析——毫升可小数，计件单位必须整数；关闭时忽略输入。
          final quantity = parseQuantityByUnit(controller.text, unit);
          if (enabled && quantity == null) {
            ScaffoldMessenger.of(context).showSnackBar(
              SnackBar(
                content: Text(
                  unitAllowsDecimals(unit)
                      ? '阈值请输入不小于 0 的数字（毫升最多 3 位小数）。'
                      : '阈值请输入 0 或正整数。',
                ),
              ),
            );
            return;
          }
          Navigator.pop(
            context,
            _ThresholdResult(
              enabled: enabled,
              quantity: quantity ?? 0,
              unit: unit,
            ),
          );
        },
      ),
    ],
  );
}

class _PersonalNoteForm extends StatefulWidget {
  const _PersonalNoteForm({required this.initial});
  final String initial;
  @override
  State<_PersonalNoteForm> createState() => _PersonalNoteFormState();
}

class _PersonalNoteFormState extends State<_PersonalNoteForm> {
  late final controller = TextEditingController(text: widget.initial);
  @override
  void dispose() {
    controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Column(
    children: [
      TextField(
        controller: controller,
        maxLines: 4,
        decoration: const InputDecoration(hintText: '只记录家庭个人备注，不自动生成用药方案。'),
      ),
      const SizedBox(height: 12),
      PrimaryButton(
        label: '保存备注',
        onPressed: () {
          if (controller.text.trim().isNotEmpty) {
            Navigator.pop(context, controller.text.trim());
          }
        },
      ),
    ],
  );
}

class _InfoLine extends StatelessWidget {
  const _InfoLine({required this.label, required this.value});
  final String label;
  final String? value;
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 8),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SizedBox(
          width: 96,
          child: Text(
            label,
            style: AppType.subhead.copyWith(
              color: AppSemanticColors.cabinetSecondary.resolveFrom(context),
            ),
          ),
        ),
        Expanded(child: Text(value?.isNotEmpty == true ? value! : '待补充')),
      ],
    ),
  );
}

String _openedLabel(String value) => switch (value) {
  'opened' => '已开封',
  'unopened' => '未开封',
  _ => '未记录',
};

String _leafletStatus(String value) => switch (value) {
  'matched' => '已匹配资料，等待本人核对',
  'user_confirmed' => '本人已核对资料',
  _ => '资料未核验',
};

String? _nullableText(String value) =>
    value.trim().isEmpty ? null : value.trim();

String _date(DateTime value) =>
    '${value.year.toString().padLeft(4, '0')}-${value.month.toString().padLeft(2, '0')}-${value.day.toString().padLeft(2, '0')}';

bool _validExpiry(String value, String precision) {
  final monthMatch = RegExp(r'^(\d{4})-(\d{2})$').firstMatch(value);
  if (precision == 'month' && monthMatch != null) {
    final month = int.parse(monthMatch.group(2)!);
    return month >= 1 && month <= 12;
  }
  final date = DateTime.tryParse(value);
  if (precision != 'day' || date == null || value.length != 10) return false;
  return _date(date) == value;
}
