"use client";

import { useSyncExternalStore } from "react";
import { ClassroomTeachingWorkspace, type ClassroomTeacherEntry } from "./classroom-teaching-workspace";
import {
  clearClassRosterFragment,
  getClassRosterHref,
  openSamePageClassRoster,
  hasClassRosterFragment,
  noClassRosterFragment,
  subscribeClassRosterFragment,
} from "@/lib/teaching/class-roster-navigation";
import { useTeachingWorkspace } from "./use-teaching-workspace";
import { EnterpriseWorkspace } from "./teaching-page-enterprise-workspace";
import { AgentWorkspace } from "./teaching-page-agent-workspace";
import { CourseSettingsWorkspace } from "./teaching-page-course-settings-workspace";
import { dashboardIcons } from "./teaching-page-dashboard-icons";
import {
  ClassInvitationDialog,
  NewClassDialog,
  NewCourseDialog,
} from "./teaching-page-dialogs";
import Link from "next/link";
import { SquaresFour } from "@phosphor-icons/react/dist/ssr/SquaresFour";
import {
  getTeachingOperationHref,
} from "@/components/teaching/teaching-operation-data";
import { localizedText } from "@/components/ui/localized-text";
import { teacherSidebarItems } from "@/data/uais";
import {
  TEACHING_CATALOG_DEMO_READ_ONLY_MESSAGE,
  TEACHING_COURSE_LOAD_FAILED_MESSAGE,
} from "./teaching-page-messages";
import {
  isConfirmedWritableTeacherCourseId,
  isSelectedTeacherCourseWriteEnabled,
} from "@/lib/teaching/course-readback";



export function TeachingPage({ entry }: { entry?: ClassroomTeacherEntry } = {}) {
  const {
    locale,
    t,
    courseCards,
    activeWorkspaceItemId: savedWorkspaceItemId,
    selectedCourseAction,
    setSelectedCourseAction,
    isNewCourseOpen,
    setIsNewCourseOpen,
    setNewClassCourseId,
    courseClasses,
    classMemberships,
    authenticatedTeacherActorId,
    writableCourseIds,
    ownershipUnresolved,
    catalogDemoCoursesVisible,
    learningChatroomGroupsEnabled,
    persistedCourseLoadError,
    membershipApprovalStatuses,
    membershipLifecycleStatuses,
    classRosterStatuses,
    pendingMembershipIds,
    pendingBulkApprovalClassIds,
    selectedClassInvitation,
    setSelectedClassInvitation,
    inviteWorkspaceCode,
    inviteWorkspaceJoinUrl,
    inviteWorkspaceStatus,
    inlineWorkspaceStatuses,
    setInlineWorkspaceStatuses,
    setInlineWorkspaceAuditStatuses,
    setInlineWorkspaceAlertStatuses,
    setInlineWorkspaceAlertNotificationStatuses,
    setInlineWorkspaceRollbackStatuses,
    createInlineWorkspaceAttemptId,
    inlineWorkspaceAuditStatuses,
    inlineWorkspaceAlertStatuses,
    inlineWorkspaceAlertNotificationStatuses,
    inlineWorkspaceRollbackStatuses,
    pendingGroupSuggestionsByCourse,
    textReasoningProvider,
    multimodalProvider,
    voiceCloneJob,
    pptNarrationJob,
    createCourseFromDraft,
    createClassForCourse,
    approveClassMembership,
    approveAllPendingMemberships,
    rejectMembership,
    removeMembership,
    newClassCourse,
    activeWorkspaceItem: savedWorkspaceItem,
    selectedActionCourse,
    selectedCourseActionLabel,
    activeCourseSettingsCourse,
    activeCourseSettingsDraft,
    openWorkspaceItem: selectWorkspaceItem,
    updateCourseSettingsDraft,
    runInlineWorkspaceAction,
    queueInlineWorkspaceAuditAlertNotifications,
    runInlineWorkspaceRollback,
    runInviteWorkspaceAction,
    copyInviteWorkspaceValue,
    inviteCourseClasses,
    selectedInviteClass,
    selectedInviteClassId,
    invitePolicyDraft,
    invitePolicyDraftError,
    selectInviteClass,
    updateInvitePolicyDraft,
    removePendingGroupSuggestion,
  } = useTeachingWorkspace();
  const rosterFragment = useSyncExternalStore(
    subscribeClassRosterFragment,
    hasClassRosterFragment,
    noClassRosterFragment,
  );
  const activeWorkspaceItemId = rosterFragment ? "course-settings" : savedWorkspaceItemId;
  const activeWorkspaceItem = rosterFragment
    ? teacherSidebarItems.find((item) => item.id === "course-settings") ?? savedWorkspaceItem
    : savedWorkspaceItem;

  function openWorkspaceItem(itemId: string) {
    clearClassRosterFragment();
    selectWorkspaceItem(itemId);
  }

  // The workspace-wide course selector. `manage` is the action every inline
  // operation runs under; the label the context panel shows comes from it.
  function selectWorkspaceCourse(courseId: string) {
    if (selectedCourseAction?.courseId !== courseId) {
      createInlineWorkspaceAttemptId("content");
      setInlineWorkspaceStatuses((current) => ({ ...current, content: undefined }));
      setInlineWorkspaceAuditStatuses((current) => ({ ...current, content: undefined }));
      setInlineWorkspaceAlertStatuses((current) => ({ ...current, content: undefined }));
      setInlineWorkspaceAlertNotificationStatuses((current) => ({ ...current, content: undefined }));
      setInlineWorkspaceRollbackStatuses((current) => ({ ...current, content: undefined }));
    }
    setSelectedCourseAction(courseId ? { courseId, action: "manage" } : undefined);
  }

  const isSelectedCourseWritable = isSelectedTeacherCourseWriteEnabled({
    writableCourseIds,
    courseId: selectedCourseAction?.courseId,
    ownershipUnresolved,
  });

  function renderActiveWorkspacePanel() {
    if (activeWorkspaceItemId === "course-settings") {
      return (
        <CourseSettingsWorkspace
          locale={locale}
          t={t}
          activeWorkspaceItem={activeWorkspaceItem}
          activeCourseSettingsCourse={activeCourseSettingsCourse}
          activeCourseSettingsDraft={activeCourseSettingsDraft}
          courseCards={courseCards}
          courseClasses={courseClasses}
          classMemberships={classMemberships}
          learningChatroomGroupsEnabled={learningChatroomGroupsEnabled}
          pendingGroupSuggestionsByCourse={pendingGroupSuggestionsByCourse}
          membershipApprovalStatuses={membershipApprovalStatuses}
          membershipLifecycleStatuses={membershipLifecycleStatuses}
          classRosterStatuses={classRosterStatuses}
          pendingMembershipIds={pendingMembershipIds}
          pendingBulkApprovalClassIds={pendingBulkApprovalClassIds}
          inlineWorkspaceStatuses={inlineWorkspaceStatuses}
          inlineWorkspaceAuditStatuses={inlineWorkspaceAuditStatuses}
          inlineWorkspaceAlertStatuses={inlineWorkspaceAlertStatuses}
          inlineWorkspaceAlertNotificationStatuses={inlineWorkspaceAlertNotificationStatuses}
          inlineWorkspaceRollbackStatuses={inlineWorkspaceRollbackStatuses}
          selectedActionCourse={selectedActionCourse}
          selectedCourseActionLabel={selectedCourseActionLabel}
          selectedCourseAction={selectedCourseAction}
          isSelectedCourseWritable={isSelectedCourseWritable}
          ownershipUnresolved={ownershipUnresolved}
          writableCourseIds={writableCourseIds}
          onSelectCourseAction={selectWorkspaceCourse}
          setIsNewCourseOpen={setIsNewCourseOpen}
          setNewClassCourseId={setNewClassCourseId}
          setSelectedClassInvitation={setSelectedClassInvitation}
          approveClassMembership={approveClassMembership}
          approveAllPendingMemberships={approveAllPendingMemberships}
          rejectMembership={rejectMembership}
          removeMembership={removeMembership}
          updateCourseSettingsDraft={updateCourseSettingsDraft}
          queueInlineWorkspaceAuditAlertNotifications={queueInlineWorkspaceAuditAlertNotifications}
          runInlineWorkspaceAction={runInlineWorkspaceAction}
          runInlineWorkspaceRollback={runInlineWorkspaceRollback}
          removePendingGroupSuggestion={removePendingGroupSuggestion}
        />
      );
    }

    if (activeWorkspaceItemId === "agents") {
      return (
      <AgentWorkspace
        locale={locale}
        activeWorkspaceItem={activeWorkspaceItem}
        authenticatedTeacherActorId={authenticatedTeacherActorId}
        inlineWorkspaceStatuses={inlineWorkspaceStatuses}
        inlineWorkspaceAuditStatuses={inlineWorkspaceAuditStatuses}
        inlineWorkspaceAlertStatuses={inlineWorkspaceAlertStatuses}
        inlineWorkspaceAlertNotificationStatuses={inlineWorkspaceAlertNotificationStatuses}
        inlineWorkspaceRollbackStatuses={inlineWorkspaceRollbackStatuses}
        multimodalProvider={multimodalProvider}
        textReasoningProvider={textReasoningProvider}
        pptNarrationJob={pptNarrationJob}
        voiceCloneJob={voiceCloneJob}
        selectedActionCourse={selectedActionCourse}
        selectedCourseActionLabel={selectedCourseActionLabel}
        selectedCourseAction={selectedCourseAction}
        isSelectedCourseWritable={isSelectedCourseWritable}
        ownershipUnresolved={ownershipUnresolved}
        courseCards={courseCards}
        onSelectCourseAction={selectWorkspaceCourse}
        t={t}
        queueInlineWorkspaceAuditAlertNotifications={queueInlineWorkspaceAuditAlertNotifications}
        runInlineWorkspaceAction={runInlineWorkspaceAction}
        runInlineWorkspaceRollback={runInlineWorkspaceRollback}
      />
    );
    }

    return (
      <EnterpriseWorkspace
        locale={locale}
        activeWorkspaceItem={activeWorkspaceItem}
        activeWorkspaceItemId={activeWorkspaceItemId}
        inlineWorkspaceStatuses={inlineWorkspaceStatuses}
        inlineWorkspaceAuditStatuses={inlineWorkspaceAuditStatuses}
        inlineWorkspaceAlertStatuses={inlineWorkspaceAlertStatuses}
        inlineWorkspaceAlertNotificationStatuses={inlineWorkspaceAlertNotificationStatuses}
        inlineWorkspaceRollbackStatuses={inlineWorkspaceRollbackStatuses}
        inviteWorkspaceCode={inviteWorkspaceCode}
        inviteWorkspaceJoinUrl={inviteWorkspaceJoinUrl}
        inviteWorkspaceStatus={inviteWorkspaceStatus}
        courseCards={courseCards}
        learningChatroomGroupsEnabled={learningChatroomGroupsEnabled}
        pendingGroupSuggestion={
          selectedCourseAction?.courseId
            ? pendingGroupSuggestionsByCourse[selectedCourseAction.courseId]
            : undefined
        }
        inviteCourseClasses={inviteCourseClasses}
        selectedInviteClass={selectedInviteClass}
        selectedInviteClassId={selectedInviteClassId}
        invitePolicyDraft={invitePolicyDraft}
        invitePolicyDraftError={invitePolicyDraftError}
        onSelectInviteClass={selectInviteClass}
        onUpdateInvitePolicyDraft={updateInvitePolicyDraft}
        onSelectCourseAction={selectWorkspaceCourse}
        selectedCourseAction={selectedCourseAction}
        isSelectedCourseWritable={isSelectedCourseWritable}
        ownershipUnresolved={ownershipUnresolved}
        selectedActionCourse={selectedActionCourse}
        selectedCourseActionLabel={selectedCourseActionLabel}
        copyInviteWorkspaceValue={copyInviteWorkspaceValue}
        queueInlineWorkspaceAuditAlertNotifications={queueInlineWorkspaceAuditAlertNotifications}
        runInlineWorkspaceAction={runInlineWorkspaceAction}
        runInlineWorkspaceRollback={runInlineWorkspaceRollback}
        runInviteWorkspaceAction={runInviteWorkspaceAction}
        onReviewGroupSuggestions={() => openWorkspaceItem("course-settings")}
      />
    );
  }

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[0_18px_48px_var(--shadow)] md:p-7">
        <h1 className="text-3xl font-semibold tracking-tight text-[var(--foreground)] sm:text-4xl">
          {t.teaching.title}
        </h1>
        <p className="mt-3 max-w-2xl text-base leading-7 text-[var(--muted)]">
          {t.teaching.summary}
        </p>
      </section>



      {persistedCourseLoadError ? (
        <section
          role="alert"
          className="rounded-2xl border border-[var(--accent-border)] bg-[var(--accent-soft)] p-4 text-sm font-semibold leading-6 text-[var(--accent)]"
        >
          <p>{localizedText(TEACHING_COURSE_LOAD_FAILED_MESSAGE, locale)}</p>
          <p className="mt-1 text-[var(--foreground)]">{persistedCourseLoadError}</p>
        </section>
      ) : null}

      <ClassroomTeachingWorkspace entry={entry} locale={locale} groupsEnabled={learningChatroomGroupsEnabled} courses={courseCards.filter((course) => isConfirmedWritableTeacherCourseId(writableCourseIds, course.id))} selectedCourseId={selectedCourseAction?.courseId} onSelectCourse={selectWorkspaceCourse} classesByCourse={courseClasses} membershipsByClass={classMemberships} onNewCourse={() => setIsNewCourseOpen(true)} onNewClass={setNewClassCourseId} onInvite={setSelectedClassInvitation} renderRoster={(classItem) => <button type="button" onClick={() => openSamePageClassRoster(getClassRosterHref(classItem.id))} className="rounded-full border border-[var(--border)] px-4 py-2 text-sm font-semibold">{locale === "zh-CN" ? "查看与审批名单" : "View and review class roster"}</button>} />

      <details open={rosterFragment} className="rounded-2xl border border-[var(--border)] p-4">
      <summary className="cursor-pointer font-semibold text-[var(--muted)]">{locale === "zh-CN" ? "高级教学工具与课程设置" : "Advanced teaching tools and course settings"}</summary>
      {catalogDemoCoursesVisible && !persistedCourseLoadError ? (
        <section
          role="status"
          className="rounded-2xl border border-[var(--accent-border)] bg-[var(--accent-soft)] p-4 text-sm font-semibold leading-6 text-[var(--accent)]"
        >
          <p>{localizedText(TEACHING_CATALOG_DEMO_READ_ONLY_MESSAGE, locale)}</p>
        </section>
      ) : null}
      <section className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[280px_minmax(0,1fr)] [&>*]:min-w-0">
        <aside className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-[0_18px_42px_var(--shadow)]">
          <h2 className="px-2 text-sm font-semibold text-[var(--muted)]">
            {t.teaching.operations}
          </h2>
          <div className="mt-3 space-y-2">
            {teacherSidebarItems.map((item) => {
              const Icon =
                dashboardIcons[item.id as keyof typeof dashboardIcons] ?? SquaresFour;
              const active = item.id === activeWorkspaceItemId;
              return (
                <Link
                  key={item.id}
                  href={getTeachingOperationHref(item.id)}
                  aria-controls="teacher-workspace-entry-panel"
                  aria-current={active ? "page" : undefined}
                  className={[
                    "flex w-full items-center gap-3 rounded-2xl border px-3 py-3 text-left outline-none transition active:translate-y-px focus-visible:ring-2 focus-visible:ring-[var(--accent)]",
                    active
                      ? "border-[var(--accent-border)] bg-[var(--accent-soft)]"
                      : "border-transparent hover:border-[var(--border)] hover:bg-[var(--surface-soft)]",
                  ].join(" ")}
                  onClick={(event) => {
                    event.preventDefault();
                    openWorkspaceItem(item.id);
                  }}
                >
                  <span
                    className={[
                      "flex size-9 shrink-0 items-center justify-center rounded-2xl",
                      active
                        ? "bg-[var(--surface)] text-[var(--accent)]"
                        : "bg-[var(--accent-soft)] text-[var(--foreground)]",
                    ].join(" ")}
                  >
                    <Icon size={18} weight="duotone" />
                  </span>
                  <span
                    className={[
                      "block text-base font-semibold",
                      active ? "text-[var(--accent)]" : "text-[var(--foreground)]",
                    ].join(" ")}
                  >
                    {localizedText(item.title, locale)}
                  </span>
                </Link>
              );
            })}
          </div>
        </aside>

        {renderActiveWorkspacePanel()}
      </section>
      </details>

      {isNewCourseOpen ? (
        <NewCourseDialog
          locale={locale}
          teacherActorId={authenticatedTeacherActorId}
          onCancel={() => setIsNewCourseOpen(false)}
          onCreate={createCourseFromDraft}
        />
      ) : null}
      {newClassCourse &&
      isConfirmedWritableTeacherCourseId(writableCourseIds, newClassCourse.id) ? (
        <NewClassDialog
          course={newClassCourse}
          locale={locale}
          onCancel={() => setNewClassCourseId(undefined)}
          onCreate={(className) => {
            if (
              !isConfirmedWritableTeacherCourseId(writableCourseIds, newClassCourse.id)
            ) {
              return;
            }
            return createClassForCourse(newClassCourse.id, className);
          }}
        />
      ) : null}
      {selectedClassInvitation ? (
        <ClassInvitationDialog
          classItem={selectedClassInvitation}
          locale={locale}
          onClose={() => setSelectedClassInvitation(undefined)}
        />
      ) : null}
    </div>
  );
}
