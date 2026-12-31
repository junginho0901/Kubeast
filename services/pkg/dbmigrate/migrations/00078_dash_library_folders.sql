-- +goose Up
-- A shared library panel or variable under a narrowed folder list is stored with visibility 'folder', as a dashboard
-- (00077): a release that knows no lists shows it to its owner alone. A variable stored so keeps its uid its own.
-- +goose StatementBegin
ALTER TABLE dash_library_panels DROP CONSTRAINT IF EXISTS dash_library_panels_visibility_check;
ALTER TABLE dash_library_panels ADD CONSTRAINT dash_library_panels_visibility_check CHECK (visibility IN ('private', 'shared', 'folder'));
ALTER TABLE dash_library_variables DROP CONSTRAINT IF EXISTS dash_library_variables_visibility_check;
ALTER TABLE dash_library_variables ADD CONSTRAINT dash_library_variables_visibility_check CHECK (visibility IN ('private', 'shared', 'folder'));
DROP INDEX IF EXISTS dash_library_variables_uid;
CREATE UNIQUE INDEX dash_library_variables_uid ON dash_library_variables (uid) WHERE uid IS NOT NULL AND deleted_at IS NULL AND visibility IN ('shared', 'folder');
-- +goose StatementEnd

-- +goose Down
UPDATE dash_library_panels SET visibility = 'private' WHERE visibility = 'folder';
UPDATE dash_library_variables SET visibility = 'private' WHERE visibility = 'folder';
ALTER TABLE dash_library_panels DROP CONSTRAINT IF EXISTS dash_library_panels_visibility_check;
ALTER TABLE dash_library_panels ADD CONSTRAINT dash_library_panels_visibility_check CHECK (visibility IN ('private', 'shared'));
ALTER TABLE dash_library_variables DROP CONSTRAINT IF EXISTS dash_library_variables_visibility_check;
ALTER TABLE dash_library_variables ADD CONSTRAINT dash_library_variables_visibility_check CHECK (visibility IN ('private', 'shared'));
DROP INDEX IF EXISTS dash_library_variables_uid;
CREATE UNIQUE INDEX dash_library_variables_uid ON dash_library_variables (uid) WHERE uid IS NOT NULL AND deleted_at IS NULL AND visibility = 'shared';
