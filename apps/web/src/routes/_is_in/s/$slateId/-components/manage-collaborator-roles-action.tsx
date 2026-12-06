import type { SlateDetail } from "@slate/shared";
import { useParams } from "@tanstack/react-router";
import { UserPlus } from "iconoir-react";
import { useCallback, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "#/components/ui/drawer";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#/components/ui/empty";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "#/components/ui/select";
import { useUpdateCollaboratorRoleMutation } from "#/lib/slates";

type Collaborator = SlateDetail["collaborators"][number];
type CollaboratorRole = "editor" | "viewer";

const renderManageRolesButton = (
  <Button
    variant="outline"
    className="bg-paper hover:border-line hover:bg-paper-raised min-h-11 w-full justify-start border-transparent"
  />
);

function CollaboratorRoleRow({
  person,
  isUpdating,
  disabled,
  onRoleChange,
}: {
  person: Collaborator;
  isUpdating: boolean;
  disabled: boolean;
  onRoleChange: (userId: string, role: CollaboratorRole) => void;
}) {
  const handleRoleChange = useCallback(
    (role: CollaboratorRole | null) => {
      if (role === "editor" || role === "viewer") onRoleChange(person.userId, role);
    },
    [onRoleChange, person.userId],
  );

  return (
    <div className="border-line flex items-center justify-between gap-4 border-b pb-3 last:border-0">
      <div className="min-w-0">
        <p className="text-ink truncate font-medium">{person.name || "Slate collaborator"}</p>
        <p className="text-muted text-xs">
          {isUpdating ? "Saving role..." : person.role === "editor" ? "Can edit" : "Can view"}
        </p>
      </div>
      <Select value={person.role} disabled={disabled} onValueChange={handleRoleChange}>
        <SelectTrigger aria-label={`Role for ${person.name || "collaborator"}`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="editor">Editor</SelectItem>
          <SelectItem value="viewer">Viewer</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}

function ManageCollaboratorRolesAction({ collaborators }: { collaborators: Collaborator[] }) {
  const { slateId } = useParams({ from: "/_is_in/s/$slateId/" });
  const [open, setOpen] = useState(false);
  const updateRole = useUpdateCollaboratorRoleMutation(slateId);
  const handleRoleChange = useCallback(
    (userId: string, role: CollaboratorRole) => updateRole.mutate({ userId, role }),
    [updateRole],
  );

  return (
    <Drawer open={open} onOpenChange={setOpen} swipeDirection="right">
      <DrawerTrigger render={renderManageRolesButton}>Manage collaborator roles</DrawerTrigger>
      <DrawerContent className="border-line bg-paper-raised text-ink rounded-sm border shadow-xl">
        <DrawerHeader>
          <DrawerTitle>Collaborator access</DrawerTitle>
          <DrawerDescription>
            Choose whether each collaborator can edit or view this slate.
          </DrawerDescription>
        </DrawerHeader>
        <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4">
          {updateRole.isError && (
            <Alert variant="destructive">
              <AlertTitle>Role change didn&apos;t save</AlertTitle>
              <AlertDescription>
                {updateRole.error.response?.data?.message ??
                  "Check your connection and choose a role to try again."}
              </AlertDescription>
            </Alert>
          )}
          {collaborators.length ? (
            collaborators.map((person) => {
              const isUpdating =
                updateRole.isPending && updateRole.variables?.userId === person.userId;
              return (
                <CollaboratorRoleRow
                  key={person.userId}
                  person={person}
                  isUpdating={isUpdating}
                  disabled={updateRole.isPending}
                  onRoleChange={handleRoleChange}
                />
              );
            })
          ) : (
            <Empty className="min-h-0 flex-1 gap-3 py-8">
              <EmptyHeader>
                <EmptyMedia variant="icon" className="mb-0 size-12 rounded-full">
                  <UserPlus aria-hidden="true" />
                </EmptyMedia>
                <EmptyTitle>No collaborators yet</EmptyTitle>
                <EmptyDescription>
                  Invite someone from Slate actions, then choose the access they need here.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </div>
      </DrawerContent>
    </Drawer>
  );
}

export { ManageCollaboratorRolesAction };
