 import bcrypt from 'bcrypt';
import crypto from 'crypto';
import { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import nodemailer from 'nodemailer';
import { pool } from '../db.js';
import {
  registerStep1Schema,
  registerStep2Schema,
} from '../validators/studentValidator.js';
import { deliveryCodeManager } from '../utils/DeliveryCodeManager.js';
import imagekit, { shouldUseImageKit } from '../config/imagekit.js';
import { getLocalUrl, deleteLocalFile } from '../config/multer.js';
import { isValidUniversityEmail, getAllUniversities } from '../models/universityModel.js';
import { deleteStudentAccount } from '../services/accountDeletionService.js';
import { getJwtSecret, JWT_EXPIRES_IN } from '../config/auth.js';
import { toLocalGhanaPhone } from '../services/smsService.js';

// Email transporter (Gmail) - Initialize only if credentials are provided
let transporter: any = null;

if (process.env.EMAIL_USER && process.env.EMAIL_PASS) {
  try {
    transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS,
      },
    });
    console.log('📧 Email transporter initialized');
  } catch (error) {
    console.log('⚠️ Email transporter initialization failed:', error);
    transporter = null;
  }
} else {
  console.log('⚠️ Email credentials not provided, email functionality disabled');
}

// STEP 1: Validate Basic Info - NO DB INSERTION
export const registerStep1 = async (req: Request, res: Response): Promise<void> => {
  console.log('🔵 REGISTER STEP 1 REQUEST RECEIVED');
  console.log('📦 Request body:', req.body);

  const parsed = registerStep1Schema.safeParse(req.body);

  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;
    console.log('❌ Validation failed:', fieldErrors);

    const errorMessages = Object.entries(fieldErrors)
      .map(([field, errors]) => `${field}: ${errors.join(', ')}`)
      .join(' | ');

    res.status(400).json({
      error: 'Validation failed',
      details: fieldErrors,
      message: errorMessages
    });
    return;
  }

  // Extract all fields including hall_of_residence and room_number
  const {
    student_id,
    email,
    first_name,
    last_name,
    phone,
    gender,
    date_of_birth,
    hall_of_residence,  // CHANGED: from address to hall_of_residence
    room_number = null, // NEW: Room number field
    role = 'buyer_seller',
    delivery_code = null,
    university = null,
    program = null,
    graduation_year = null,
  } = parsed.data;

  // Validate university email domain if university is selected
  if (university) {
    const isValidEmail = await isValidUniversityEmail(email, university);
    if (!isValidEmail) {
      res.status(400).json({
        error: 'Invalid email domain',
        message: `Email must be from ${university} domain. Please use your university email address.`
      });
      return;
    }
  }

  try {
    // Validate delivery code if role is 'delivery'
    if (role === 'delivery') {
      if (!delivery_code) {
        res.status(400).json({ error: 'Delivery access code is required for delivery role' });
        return;
      }

      const validationResult = await deliveryCodeManager.validateCode(delivery_code);
      if (!validationResult.isValid) {
        res.status(400).json({ error: validationResult.message });
        return;
      }
    }

    // Check if student already exists (for validation only)
    console.log('🔍 Checking if student exists...');
    const exists = await pool.query(
      'SELECT * FROM students WHERE email = $1 OR student_id = $2',
      [email, student_id]
    );

    if (exists.rows.length > 0) {
      console.log('⚠️ Student already exists with email:', email, 'or student_id:', student_id);
      res.status(409).json({
        error: 'Student with this email or student ID already exists.',
        existing_student: {
          email: exists.rows[0].email,
          student_id: exists.rows[0].student_id
        }
      });
      return;
    }

    console.log('✅ REGISTRATION STEP 1 VALIDATION COMPLETED SUCCESSFULLY');
    console.log('👤 Student validated:', student_id);
    console.log('🎯 Role:', role);
    console.log('🏠 Hall of residence:', hall_of_residence);
    if (room_number) console.log('🚪 Room number:', room_number);
    if (role === 'delivery') {
      console.log('🚚 Delivery code validated:', delivery_code);
    }

    // Return success response with validation info (NO DB INSERTION)
    res.status(200).json({
      success: true,
      student_id: student_id,
      message: 'Step 1 validated successfully. Proceed to Step 2.',
      student: {
        student_id: student_id,
        email: email,
        first_name: first_name,
        last_name: last_name,
        role: role,
        university: university,
        program: program
      }
    });
  } catch (err: any) {
    console.error('❌ Step 1 Validation Error:', err);
    console.error('Error details:', {
      message: err.message,
      code: err.code,
      detail: err.detail,
      table: err.table,
      constraint: err.constraint
    });

    res.status(500).json({
      error: 'Step 1 validation failed',
      message: err.message,
      code: err.code
    });
  }
};

// COMPLETE REGISTRATION: Single INSERT with all data from Step 1 + Step 2
export const completeRegistration = async (req: Request, res: Response): Promise<void> => {
  console.log('🔵 COMPLETE REGISTRATION REQUEST RECEIVED');
  console.log('📦 Request body:', req.body);
  console.log('🖼 Files received:', req.files ? Object.keys(req.files) : 'No files');

  if (req.files) {
    const files = req.files as { [fieldname: string]: Express.Multer.File[] };
    console.log('📸 Profile picture:', files['profile_picture']?.[0]?.filename || 'Not received');
    console.log('🆔 ID card:', files['id_card']?.[0]?.filename || 'Not received');
  }

  const parsed = registerStep2Schema.safeParse(req.body);

  if (!parsed.success) {
    console.log('❌ Validation failed:', parsed.error.flatten().fieldErrors);
    res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  const { password, confirmPassword } = parsed.data;

  if (password !== confirmPassword) {
    console.log('❌ Passwords do not match');
    res.status(400).json({ error: 'Passwords do not match' });
    return;
  }

  // Extract all Step 1 data from request body (should be sent from frontend)
  const {
    student_id,
    email,
    first_name,
    last_name,
    phone,
    gender,
    date_of_birth,
    hall_of_residence,
    room_number = null,
    role = 'buyer_seller',
    delivery_code = null,
    university = null,
    program = null,
    graduation_year = null,
  } = req.body;

  if (!phone) {
    res.status(400).json({ error: 'Phone number is required. It is used to send your password reset codes.' });
    return;
  }
  // Stored in one format (0241234567) so password reset texts always find it.
  const phoneLocal = toLocalGhanaPhone(String(phone));
  if (!phoneLocal) {
    res.status(400).json({ error: 'Enter a valid Ghanaian mobile number, for example 0241234567.' });
    return;
  }

  // Gender and hall of residence are required (the form asks for both).
  if (!gender || !['Male', 'Female', 'Other'].includes(String(gender))) {
    res.status(400).json({ error: 'Please select your gender.' });
    return;
  }
  if (!hall_of_residence || !String(hall_of_residence).trim()) {
    res.status(400).json({ error: 'Please select your hall of residence (or "Off-Campus").' });
    return;
  }

  // Date of birth is no longer asked for at registration.
  if (!student_id || !email || !first_name || !last_name) {
    console.log('❌ Missing required fields from Step 1');
    res.status(400).json({ error: 'Missing required registration data from Step 1.' });
    return;
  }

  const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
  const profilePicFile = files?.['profile_picture']?.[0];
  const idCardFile = files?.['id_card']?.[0];

  // For testing purposes, make files optional
  if (!profilePicFile || !idCardFile) {
    console.log('⚠️ No files provided - this is allowed for testing');
  }

  try {
    console.log('🔐 Hashing password for student:', student_id);
    const hashedPassword = await bcrypt.hash(password, 8); // Reduced from 10 to 8 for faster registration

    // Upload profile picture and ID card conditionally (ImageKit or local)
    let profilePictureUrl = null;
    let idCardUrl = null;

    const uploadPromises: Promise<any>[] = [];

    if (profilePicFile) {
      if (shouldUseImageKit() && imagekit && profilePicFile.buffer) {
        const profileUploadPromise = imagekit.upload({
          file: profilePicFile.buffer,
          fileName: `${student_id}-profile-${Date.now()}.jpg`,
          folder: "/unyva_profiles",
        }).then(result => {
          profilePictureUrl = result.url;
          console.log('📸 Profile picture uploaded to ImageKit:', profilePictureUrl);
          return pool.query('UPDATE students SET profile_picture = $1 WHERE student_id = $2', [result.url, student_id]);
        }).catch(error => {
          console.error('⚠️ Profile picture upload failed:', error.message);
        });
        uploadPromises.push(profileUploadPromise);
      } else {
        // Local storage: multer.diskStorage should have saved file
        const filename = (profilePicFile.filename as string) || profilePicFile.originalname;
        profilePictureUrl = getLocalUrl('profiles', filename);
        // update DB asynchronously
        uploadPromises.push(pool.query('UPDATE students SET profile_picture = $1 WHERE student_id = $2', [profilePictureUrl, student_id]));
        console.log('📸 Profile picture saved locally:', profilePictureUrl);
      }
    }

    if (idCardFile) {
      if (shouldUseImageKit() && imagekit && idCardFile.buffer) {
        const idCardUploadPromise = imagekit.upload({
          file: idCardFile.buffer,
          fileName: `${student_id}-idcard-${Date.now()}.jpg`,
          folder: "/unyva_idcards",
          // ID cards are personal documents: private files only open through
          // a signed URL (ImageKit dashboard or a signed link), never publicly.
          isPrivateFile: true,
        }).then(result => {
          idCardUrl = result.url;
          console.log('🆔 ID card stored privately for', student_id);
          return pool.query('UPDATE students SET id_card = $1 WHERE student_id = $2', [result.url, student_id]);
        }).catch(error => {
          console.error('⚠️ ID card upload failed:', error.message);
        });
        uploadPromises.push(idCardUploadPromise);
      } else {
        const filename = (idCardFile.filename as string) || idCardFile.originalname;
        idCardUrl = getLocalUrl('idcards', filename);
        uploadPromises.push(pool.query('UPDATE students SET id_card = $1 WHERE student_id = $2', [idCardUrl, student_id]));
        console.log('🆔 ID card saved locally:', idCardUrl);
      }
    }

    // Fire-and-forget updates
    Promise.allSettled(uploadPromises).then(results => {
      console.log('📤 Image upload/update results:', results.map(r => r.status));
    });

    // Optional: older app versions still send "DD-MM-YYYY"; store it as YYYY-MM-DD, otherwise leave it empty.
    const dobMatch = /^(\d{2})-(\d{2})-(\d{4})$/.exec(String(date_of_birth ?? '').trim());
    const formattedDob = dobMatch ? `${dobMatch[3]}-${dobMatch[2]}-${dobMatch[1]}` : null;

    // Get university_id from universities table if university is provided
    let universityId = null;
    if (university) {
      const universityResult = await pool.query(
        'SELECT id FROM universities WHERE name = $1',
        [university]
      );
      if (universityResult.rows.length > 0) {
        universityId = universityResult.rows[0].id;
        console.log('🏫 Found university ID:', universityId, 'for university:', university);
      }
    }

    const verificationToken = crypto.randomBytes(32).toString('hex');

    console.log('💾 Inserting complete student record into database...');
    const insertResult = await pool.query(
      `INSERT INTO students
        (student_id, email, first_name, last_name, phone, gender, date_of_birth,
         hall_of_residence, room_number, password, profile_picture, id_card,
         verification_token, is_verified, role, delivery_code, is_delivery_approved,
         university, university_id, program, graduation_year, registration_complete)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
       RETURNING student_id, email, first_name, last_name, phone, role, university, program`,
      [
        student_id,
        email,
        first_name,
        last_name,
        phoneLocal,
        gender,
        formattedDob,
        hall_of_residence,
        room_number,
        hashedPassword,
        profilePictureUrl,
        idCardUrl,
        verificationToken,
        true, // is_verified
        role,
        delivery_code,
        role === 'delivery', // is_delivery_approved
        university,
        universityId,
        program,
        graduation_year,
        true, // registration_complete
      ]
    );

    console.log('✅ Student registration completed successfully:', insertResult.rows[0]);

    // Mark delivery code as used if role is delivery
    if (role === 'delivery' && delivery_code) {
      await deliveryCodeManager.useCode(delivery_code, student_id);
      console.log('✅ Delivery code marked as used:', delivery_code);
    }

    // Send verification email asynchronously (fire-and-forget)
    if (transporter) {
      const verifyLink = `${process.env.BASE_URL}/api/students/verify-email?token=${verificationToken}`;
      transporter.sendMail({
        from: `"Unyva UG" <${process.env.EMAIL_USER}>`,
        to: email,
        subject: 'Verify your Unyva account',
        html: `<p>Hello ${first_name},</p>
               <p>Please click the link below to verify your email:</p>
               <a href="${verifyLink}">${verifyLink}</a>`,
      }).then(() => {
        console.log('📧 Verification email sent to:', email);
      }).catch((emailError: any) => {
        console.log('⚠️ Email sending failed, but registration continues:', emailError?.message || 'Unknown error');
      });
    } else {
      console.log('⚠️ Email transporter not available, skipping email verification');
    }

    console.log('✅ COMPLETE REGISTRATION FINISHED SUCCESSFULLY');
    console.log('👤 Student ID:', student_id);
    console.log('📸 Profile picture saved:', profilePicFile?.filename || 'No file uploaded');
    console.log('🆔 ID card saved:', idCardFile?.filename || 'No file uploaded');
    console.log('🎯 Role:', role);
    console.log('🏠 Hall of residence:', hall_of_residence);
    if (room_number) console.log('🚪 Room number:', room_number);
    if (role === 'delivery') {
      console.log('🚚 Delivery code used:', delivery_code);
    }

    res.status(201).json({
      message: 'Registration completed successfully!',
      student: insertResult.rows[0]
    });
  } catch (err: any) {
    console.error('❌ Complete Registration Error:', err);
    console.error('Error details:', {
      message: err.message,
      code: err.code,
      detail: err.detail,
      table: err.table,
      constraint: err.constraint
    });

    // Handle duplicate student_id with 409 response
    if (err.code === '23505') { // Unique violation
      res.status(409).json({
        error: 'Student with this email or student ID already exists.',
        details: err.detail
      });
    } else {
      res.status(500).json({
        error: 'Registration failed',
        message: err.message,
        code: err.code
      });
    }
  }
};

// VERIFY EMAIL - NO CHANGES NEEDED
export const verifyEmail = async (req: Request, res: Response): Promise<void> => {
  const { token } = req.query;

  if (!token || typeof token !== 'string') {
    res.status(400).json({ error: 'Invalid verification token' });
    return;
  }

  try {
    const result = await pool.query(
      `UPDATE students 
       SET is_verified = TRUE, verification_token = NULL 
       WHERE verification_token = $1 
       RETURNING *`,
      [token]
    );

    if (result.rows.length === 0) {
      res.status(400).json({ error: 'Invalid or expired token' });
      return;
    }

    res.status(200).json({ message: 'Email verified successfully!' });
  } catch (err) {
    console.error('❌ Email Verification Error:', err);
    res.status(500).json({ error: 'Email verification failed' });
  }
};

// LOGIN - UPDATED TO INCLUDE ROLE IN RESPONSE
export const loginStudent = async (req: Request, res: Response): Promise<void> => {
  const { student_id, password } = req.body ?? {};

  if (!student_id || !password) {
    res.status(400).json({ error: 'Student ID and password are required' });
    return;
  }

  try {
    const result = await pool.query(
      'SELECT * FROM students WHERE student_id = $1',
      [String(student_id).trim()]
    );

    const student = result.rows[0];

    // Same answer for an unknown ID and a wrong password, so IDs cannot be probed.
    if (!student || !student.password || !(await bcrypt.compare(String(password), student.password))) {
      res.status(401).json({ error: 'Invalid student ID or password' });
      return;
    }

    // Include role in JWT token
    const token = jwt.sign(
      {
        student_id: student.student_id,
        email: student.email,
        first_name: student.first_name,
        last_name: student.last_name,
        role: student.role || 'buyer_seller',
      },
      getJwtSecret(),
      { expiresIn: JWT_EXPIRES_IN }
    );

    // Return role information in response
    res.status(200).json({
      message: 'Login successful',
      token,
      student: {
        student_id: student.student_id,
        email: student.email,
        first_name: student.first_name,
        last_name: student.last_name,
        phone: student.phone,
        gender: student.gender,
        date_of_birth: student.date_of_birth,
        hall_of_residence: student.hall_of_residence,
        room_number: student.room_number,
        profile_picture: student.profile_picture,
        role: student.role || 'buyer_seller',
        is_delivery_approved: student.is_delivery_approved,
        university: student.university,
        program: student.program,
      },
    });
  } catch (err) {
    console.error('❌ Login error:', err);
    res.status(500).json({ error: 'Login failed' });
  }
};

// GET: Logged-in student's profile - UPDATED TO INCLUDE NEW FIELDS
export const getStudentProfile = async (req: any, res: Response): Promise<void> => {
  try {
    const studentIdFromToken = req.user?.student_id;

    if (!studentIdFromToken) {
      res.status(401).json({ error: 'Unauthorized: No student ID found in token' });
      return;
    }

    // Include all fields in profile response
    const result = await pool.query(
      `SELECT student_id, email, first_name, last_name, phone, gender,
              date_of_birth, hall_of_residence, room_number, profile_picture, role,
              is_delivery_approved, university, program, graduation_year
       FROM students WHERE student_id = $1`,
      [studentIdFromToken]
    );

    if (result.rows.length === 0) {
      res.status(404).json({ error: 'Student not found' });
      return;
    }

    res.status(200).json({ student: result.rows[0] });
  } catch (err) {
    console.error('❌ Get Profile Error:', err);
    res.status(500).json({ error: 'Failed to fetch profile' });
  }
};

// GET: Student profile by ID - UPDATED TO INCLUDE NEW FIELDS
export const getStudentProfileById = async (req: Request, res: Response): Promise<void> => {
  try {
    const { studentId } = req.params;

    // Include all fields in profile response
    const result = await pool.query(
      `SELECT student_id, email, first_name, last_name, phone, gender,
              date_of_birth, hall_of_residence, room_number, profile_picture, role,
              is_delivery_approved, university, program, graduation_year
       FROM students WHERE student_id = $1`,
      [studentId]
    );

    if (result.rows.length === 0) {
      res.status(404).json({ error: 'Student not found' });
      return;
    }

    res.status(200).json({ student: result.rows[0] });
  } catch (err) {
    console.error('❌ Get Profile By ID Error:', err);
    res.status(500).json({ error: 'Failed to fetch profile' });
  }
};

// UPDATE: Student profile - UPDATED TO HANDLE FORM DATA PROPERLY
export const updateStudentProfile = async (req: any, res: Response): Promise<void> => {
  try {
    const studentIdFromToken = req.user?.student_id;

    if (!studentIdFromToken) {
      res.status(401).json({ error: 'Unauthorized: No student ID found in token' });
      return;
    }

    console.log('🔄 UPDATE PROFILE REQUEST RECEIVED');
    console.log('📦 req.method:', req.method);
    console.log('📦 req.url:', req.url);
    console.log('📦 req.body:', req.body);
    console.log('🖼 req.files:', req.files ? req.files.length : 'No files');
    console.log('🔑 req.headers.content-type:', req.headers['content-type']);
    console.log('🔑 req.headers.authorization:', req.headers['authorization'] ? 'Present' : 'Missing');

    // Handle both regular body data and form data
    const { first_name, last_name, phone, gender, hall_of_residence, room_number } = req.body;

    console.log('📝 Extracted fields:', { first_name, last_name, phone, gender, hall_of_residence, room_number });
    console.log('🔍 Field types:', {
      first_name: typeof first_name,
      last_name: typeof last_name,
      phone: typeof phone,
      gender: typeof gender,
      hall_of_residence: typeof hall_of_residence,
      room_number: typeof room_number
    });

    // Handle profile picture upload - with upload.any(), files are in req.files
    let profilePictureUrl = null;
    if (req.files && req.files.length > 0) {
      console.log('📁 Files found:', req.files.length);
      req.files.forEach((file: Express.Multer.File, index: number) => {
        console.log(`📁 File ${index}: fieldname=${file.fieldname}, filename=${file.filename}, size=${file.size}`);
      });
      const profilePicFile = req.files.find((file: Express.Multer.File) => file.fieldname === 'profile_picture');
      if (profilePicFile) {
        if (shouldUseImageKit() && imagekit && profilePicFile.buffer) {
          const profileResult = await imagekit.upload({
            file: profilePicFile.buffer,
            fileName: `${studentIdFromToken}-profile-${Date.now()}.jpg`,
            folder: "/unyva_profiles",
          });
          profilePictureUrl = profileResult.url;
          console.log('📸 Profile picture uploaded to ImageKit:', profilePictureUrl);
        } else {
          // Local storage
          const filename = (profilePicFile.filename as string) || profilePicFile.originalname;
          profilePictureUrl = getLocalUrl('profiles', filename);
          console.log('📸 Profile picture saved locally:', profilePictureUrl);
        }
      } else {
        console.log('⚠️ No profile_picture file found in req.files');
      }
    } else {
      console.log('⚠️ No files in req.files');
    }

    // Build dynamic update query based on provided fields
    const updateFields = [];
    const values = [];
    let paramIndex = 1;

    if (first_name !== undefined && first_name !== '') {
      if (Array.isArray(first_name)) {
        console.log('⚠️ Warning: first_name is an array, using first element:', first_name[0]);
        updateFields.push(`first_name = $${paramIndex++}`);
        values.push(first_name[0]);
      } else {
        updateFields.push(`first_name = $${paramIndex++}`);
        values.push(first_name);
      }
    }
    if (last_name !== undefined && last_name !== '') {
      if (Array.isArray(last_name)) {
        console.log('⚠️ Warning: last_name is an array, using first element:', last_name[0]);
        updateFields.push(`last_name = $${paramIndex++}`);
        values.push(last_name[0]);
      } else {
        updateFields.push(`last_name = $${paramIndex++}`);
        values.push(last_name);
      }
    }
    if (phone !== undefined && phone !== '') {
      if (Array.isArray(phone)) {
        console.log('⚠️ Warning: phone is an array, using first element:', phone[0]);
        updateFields.push(`phone = $${paramIndex++}`);
        values.push(phone[0]);
      } else {
        updateFields.push(`phone = $${paramIndex++}`);
        values.push(phone);
      }
    }
    if (gender !== undefined && gender !== '') {
      if (Array.isArray(gender)) {
        console.log('⚠️ Warning: gender is an array, using first element:', gender[0]);
        updateFields.push(`gender = $${paramIndex++}`);
        values.push(gender[0]);
      } else {
        updateFields.push(`gender = $${paramIndex++}`);
        values.push(gender);
      }
    }
    if (hall_of_residence !== undefined && hall_of_residence !== '') {
      if (Array.isArray(hall_of_residence)) {
        console.log('⚠️ Warning: hall_of_residence is an array, using first element:', hall_of_residence[0]);
        updateFields.push(`hall_of_residence = $${paramIndex++}`);
        values.push(hall_of_residence[0]);
      } else {
        updateFields.push(`hall_of_residence = $${paramIndex++}`);
        values.push(hall_of_residence);
      }
    }
    if (room_number !== undefined && room_number !== '') {
      if (Array.isArray(room_number)) {
        console.log('⚠️ Warning: room_number is an array, using first element:', room_number[0]);
        updateFields.push(`room_number = $${paramIndex++}`);
        values.push(room_number[0]);
      } else {
        updateFields.push(`room_number = $${paramIndex++}`);
        values.push(room_number);
      }
    }
    if (profilePictureUrl !== null) {
      updateFields.push(`profile_picture = $${paramIndex++}`);
      values.push(profilePictureUrl);
    }

    if (updateFields.length === 0) {
      res.status(400).json({ error: 'No fields to update', reqBody: req.body });
      return;
    }



    // Add student_id at the end
    values.push(studentIdFromToken);

    const query = `
      UPDATE students
      SET ${updateFields.join(', ')}
      WHERE student_id = $${paramIndex}
      RETURNING student_id, email, first_name, last_name, phone, gender,
                date_of_birth, hall_of_residence, room_number, profile_picture, role,
                is_delivery_approved, university, program, graduation_year
    `;

    console.log('📝 Final update query:', query);
    console.log('📝 Query values:', values);

    try {
      const result = await pool.query(query, values);

      if (result.rows.length === 0) {
        res.status(404).json({ error: 'Student not found' });
        return;
      }

      res.status(200).json({
        message: 'Profile updated successfully',
        student: result.rows[0]
      });
    } catch (queryError: any) {
      console.error('❌ Database query error:', queryError);
      res.status(500).json({
        error: 'Database query failed',
        message: queryError.message,
        code: queryError.code,
        detail: queryError.detail
      });
    }
  } catch (err: any) {
    console.error('❌ Update Profile Error:', err);
    console.error('Error details:', {
      message: err.message,
      code: err.code,
      detail: err.detail,
      table: err.table,
      constraint: err.constraint,
      stack: err.stack
    });
    res.status(500).json({
      error: 'Failed to update profile',
      message: err.message,
      code: err.code,
      detail: err.detail
    });
  }
};

// DELETE /api/students/delete-account: the signed-in student deletes their own account.
export const deleteAccount = async (req: any, res: Response): Promise<void> => {
  const studentId = req.user?.student_id ? String(req.user.student_id) : null;
  if (!studentId) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  // Older app versions also send an email / student_id in the body. Only the
  // signed-in account can ever be deleted; a different identifier is refused.
  const { email, student_id } = req.body ?? {};
  const tokenEmail = String(req.user?.email ?? '').toLowerCase();
  if (
    (student_id != null && String(student_id) !== studentId) ||
    (email && tokenEmail && String(email).toLowerCase() !== tokenEmail)
  ) {
    res.status(403).json({ error: 'You can only delete your own account' });
    return;
  }

  try {
    const result = await deleteStudentAccount(studentId);
    if (!result.ok) {
      if (result.reason === 'not_found') {
        res.status(404).json({ error: 'Account not found' });
      } else {
        res.status(409).json({
          error: 'Your account could not be deleted right now. Please contact support so we can remove it for you.',
        });
      }
      return;
    }

    res.status(200).json({
      message:
        'Account deleted. Your profile, listings and pictures have been removed. Orders you took part in are kept for the other person without your details.',
      deleted_student: result.student,
    });
  } catch (err: any) {
    console.error('❌ Account deletion failed:', err?.message ?? err);
    res.status(500).json({ error: 'Failed to delete account' });
  }
};
