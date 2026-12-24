import { Router } from 'express';
import { authenticate, authorize } from '../../middleware/auth.middleware.js';
import { documentUpload } from '../../middleware/documentUpload.middleware.js';
import { idParam, validate } from '../../middleware/validate.middleware.js';
import { fieldsPayloadSchema, signersPayloadSchema } from '../zoho-sign/zohoSign.validation.js';
import { requireDocument } from './documents.access.js';
import * as controller from './documents.controller.js';
import { listQuerySchema, updateDocumentSchema, uploadBodySchema } from './documents.validation.js';

export const documentsRouter = Router();

documentsRouter.use(authenticate);

documentsRouter.post('/upload', authorize('documents:create'), documentUpload, validate(uploadBodySchema), controller.upload);
documentsRouter.get('/', authorize('documents:read'), validate(listQuerySchema, 'query'), controller.list);
documentsRouter.get('/stats', authorize('documents:read'), controller.stats);
documentsRouter.get('/categories', authorize('documents:read'), controller.categories);

const byId = [validate(idParam, 'params')];

documentsRouter.get('/:id', ...byId, requireDocument('read'), controller.getOne);
documentsRouter.put('/:id', ...byId, validate(updateDocumentSchema), requireDocument('write'), controller.update);
documentsRouter.delete('/:id', ...byId, requireDocument('delete'), controller.remove);

documentsRouter.put('/:id/signers', ...byId, validate(signersPayloadSchema), requireDocument('write'), controller.replaceSigners);
documentsRouter.put('/:id/fields', ...byId, validate(fieldsPayloadSchema), requireDocument('write'), controller.replaceFields);
documentsRouter.get('/:id/activity', ...byId, requireDocument('read'), controller.activity);

documentsRouter.get('/:id/original', ...byId, requireDocument('read'), controller.downloadOriginal);
documentsRouter.get('/:id/signed', ...byId, requireDocument('read'), controller.downloadSigned);
documentsRouter.get('/:id/certificate', ...byId, requireDocument('read'), controller.downloadCertificate);
